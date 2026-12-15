// serve.mjs - Static HTTP server for build-wasm/web (Self WebAssembly site)
//
//   node serve.mjs <dir> [port [host]]   (default port 8080, host 127.0.0.1)
//
// Zero COOP/COEP headers (no SharedArrayBuffer / no pthreads) so local dev
// matches GitHub Pages hosting identically.

import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gz': 'application/gzip',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.self': 'text/plain; charset=utf-8',
  '.snap': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

const stat = (p) => {
  try { return statSync(p); } catch { return null; }
};

export const handler = (root) => {
  root = resolve(root);
  return (req, res) => {
    const reply = (status, headers = {}, body = '') => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply(405, { Allow: 'GET, HEAD' }, 'Method not allowed\n');
    }

    const url = new URL(req.url, 'http://localhost');
    let reqPath;
    try { reqPath = decodeURIComponent(url.pathname); } catch { reqPath = null; }
    if (reqPath == null || reqPath.includes('\0')) return reply(400, {}, 'Bad request\n');

    let file = resolve(root, '.' + reqPath);
    if (file !== root && !file.startsWith(root + sep)) return reply(403, {}, 'Forbidden\n');

    let info = stat(file);
    if (info && info.isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        return reply(301, { Location: `${url.pathname}/${url.search}` });
      }
      file = join(file, 'index.html');
      info = stat(file);
    }
    if (!info || !info.isFile()) return reply(404, {}, 'Not found\n');

    const headers = {
      'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Last-Modified': info.mtime.toUTCString(),
      'X-Content-Type-Options': 'nosniff',
    };

    const since = Date.parse(req.headers['if-modified-since'] || '');
    if (!req.headers.range && since >= Math.floor(info.mtimeMs / 1000) * 1000) {
      return reply(304, headers);
    }

    const size = info.size;
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (match && (match[1] || match[2])) {
        if (match[1]) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(Number(match[2]), size - 1);
        } else {
          start = Math.max(0, size - Number(match[2]));
        }
      }
      if (!match || !(match[1] || match[2]) || start > end || start >= size) {
        return reply(416, { 'Content-Range': `bytes */${size}` });
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }

    headers['Content-Length'] = String(size === 0 ? 0 : end - start + 1);
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();
    const stream = createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };
};

export const serve = (root, { port = 8080, host = '127.0.0.1' } = {}) =>
  new Promise((resolvePromise, reject) => {
    const server = createServer(handler(root));
    server.on('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const hostStr = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address;
      resolvePromise({
        server,
        url: `http://${hostStr}:${addr.port}/`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, port = '8080', host = '127.0.0.1'] = process.argv.slice(2);
  if (!dir || !/^\d+$/.test(port)) {
    process.stderr.write('usage: node serve.mjs <dir> [port [host]]\n');
    process.exit(2);
  }
  if (!stat(dir) || !stat(dir).isDirectory()) {
    process.stderr.write(`serve.mjs: ${dir} is not a directory (run make wasm first)\n`);
    process.exit(1);
  }
  const { url } = await serve(dir, { port: Number(port), host });
  const local = /^(127\.0\.0\.1|localhost|::1)$/.test(host) ? url.replace(/\/\/[^/]*:/, '//localhost:') : url;
  process.stdout.write(`Serving ${resolve(dir)} at ${local} (Ctrl-C stops)\n`);
}
