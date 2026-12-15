// stage-web.mjs - Stage build-wasm/web/ for local serving & GitHub Pages
//
//   node stage-web.mjs <srcdir> <wasm_dir>
//
// Copies SelfWeb.js, SelfWeb.wasm, packaging/emscripten/web/*, gzips built
// snapshots (Self-core.snap, Self-morphic.snap if present), and generates
// build-wasm/web/manifest.json with exact sizes & SHA-256 checksums.

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');

const [srcdirArg, wasmDirArg] = process.argv.slice(2);
if (!srcdirArg || !wasmDirArg) {
  process.stderr.write('usage: node stage-web.mjs <srcdir> <wasm_dir>\n');
  process.exit(2);
}

const srcdir = resolve(srcdirArg);
const wasmDir = resolve(wasmDirArg);
const cmakeVmDir = join(wasmDir, 'cmake', 'vm');
const webSrcDir = join(srcdir, 'packaging', 'emscripten', 'web');
const webOutDir = join(wasmDir, 'web');
const snapOutDir = join(webOutDir, 'snapshots');

mkdirSync(webOutDir, { recursive: true });
mkdirSync(snapOutDir, { recursive: true });

// 1. Copy SelfWeb.js and SelfWeb.wasm
const vmAssets = ['SelfWeb.js', 'SelfWeb.wasm'];
const vmMeta = {};
for (const name of vmAssets) {
  const src = join(cmakeVmDir, name);
  if (!existsSync(src)) {
    process.stderr.write(`stage-web.mjs: missing ${src}\n`);
    process.exit(1);
  }
  const dst = join(webOutDir, name);
  copyFileSync(src, dst);
  const buf = readFileSync(dst);
  vmMeta[name] = { size: buf.length, sha256: sha256Hex(buf) };
}

// 2. Inventory static web assets (sorted for deterministic buildId)
const staticFiles = [];
if (existsSync(webSrcDir)) {
  for (const entry of readdirSync(webSrcDir).sort()) {
    const src = join(webSrcDir, entry);
    if (statSync(src).isFile()) {
      const buf = readFileSync(src);
      staticFiles.push({ name: entry, buf, sha256: sha256Hex(buf) });
    }
  }
}

// 3. Remove stale *.snap.gz entries, compress available snapshots, and record manifest entries
for (const entry of readdirSync(snapOutDir)) {
  if (entry.endsWith('.snap.gz')) {
    const stalePath = join(snapOutDir, entry);
    if (lstatSync(stalePath).isDirectory()) {
      rmSync(stalePath, { recursive: true, force: true });
    } else {
      unlinkSync(stalePath);
    }
  }
}

const SNAP_CATALOG = [
  {
    id: 'core',
    name: 'Self Core (Console REPL)',
    description: 'Core Self environment with scheduler, tests, and interactive prompt.',
    srcFile: 'Self-core.snap',
    mode: 'console',
    default: true,
  },
  {
    id: 'morphic',
    name: 'Self Morphic (UI2 Desktop)',
    description: 'Full Self environment with Morphic UI2 graphical world.',
    srcFile: 'Self-morphic.snap',
    mode: 'morphic',
    default: false,
  },
];

const snapshots = [];
for (const spec of SNAP_CATALOG) {
  const src = join(wasmDir, spec.srcFile);
  if (!existsSync(src)) continue;
  const raw = readFileSync(src);
  if (raw.length === 0) {
    process.stderr.write(`stage-web.mjs: empty snapshot file ${src}\n`);
    process.exit(1);
  }
  const gz = gzipSync(raw, { level: 9 });
  const gzName = `${spec.srcFile}.gz`;
  const gzPath = join(snapOutDir, gzName);
  writeFileSync(gzPath, gz);

  snapshots.push({
    id: spec.id,
    name: spec.name,
    description: spec.description,
    mode: spec.mode,
    default: spec.default,
    path: `snapshots/${gzName}`,
    url: `./snapshots/${gzName}`,
    fileName: spec.srcFile,
    size: raw.length,
    gzSize: gz.length,
    sha256: sha256Hex(raw),
    gzSha256: sha256Hex(gz),
  });
}

const buildId = sha256Hex(
  Buffer.from(
    [
      vmMeta['SelfWeb.wasm'].sha256,
      vmMeta['SelfWeb.js'].sha256,
      snapshots.map((s) => s.sha256).join(','),
      staticFiles.map((f) => `${f.name}:${f.sha256}`).join(','),
    ].join('|')
  )
).slice(0, 12);

// 4. Write static web assets, replacing @BUILD@ in .html and .js for GitHub Pages cache-busting
for (const file of staticFiles) {
  const dst = join(webOutDir, file.name);
  if (file.name.endsWith('.html') || file.name.endsWith('.js')) {
    const text = file.buf.toString('utf8').replaceAll('@BUILD@', buildId);
    writeFileSync(dst, text, 'utf8');
  } else {
    writeFileSync(dst, file.buf);
  }
}
writeFileSync(join(webOutDir, '.nojekyll'), '');

const manifest = {
  schemaVersion: 1,
  buildId,
  generatedAt: new Date().toISOString(),
  vm: {
    js: { url: './SelfWeb.js', ...vmMeta['SelfWeb.js'] },
    wasm: { url: './SelfWeb.wasm', ...vmMeta['SelfWeb.wasm'] },
  },
  snapshots,
};

writeFileSync(join(webOutDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
process.stdout.write(
  `Staged ${webOutDir} (build ${buildId}, ${snapshots.length} snapshot(s): ${snapshots.map((s) => `${s.id}=${(s.gzSize / 1048576).toFixed(2)}MB gz`).join(', ') || 'none'})\n`
);
