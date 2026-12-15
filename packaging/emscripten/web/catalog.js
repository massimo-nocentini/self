// catalog.js - Load manifest.json and fetch + inflate gzipped Self snapshots.
// Uses strictly relative URLs so GitHub Pages project subpaths work without config.

export async function loadManifest(baseUrl = './manifest.json') {
  const res = await fetch(baseUrl, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${baseUrl}: HTTP ${res.status}`);
  }
  return res.json();
}

export function pickSnapshot(manifest, preferredId = 'core') {
  const list = manifest?.snapshots || [];
  return (
    list.find((s) => s.id === preferredId) ||
    list.find((s) => s.default) ||
    list[0] ||
    null
  );
}

export async function gunzipBytes(gzBytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([gzBytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error('Browser lacks DecompressionStream("gzip")');
}

async function sha256Hex(bytes) {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function fetchSnapshot(entry, { buildId = '', onProgress = null, verifyHash = true } = {}) {
  const suffix = buildId ? `?v=${encodeURIComponent(buildId)}` : '';
  const url = `${entry.url}${suffix}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch snapshot ${url}: HTTP ${res.status}`);
  }

  const total = Number(res.headers.get('content-length')) || entry.gzSize || 0;
  let gzBytes;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (onProgress) onProgress({ phase: 'download', loaded: received, total });
    }
    gzBytes = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      gzBytes.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    gzBytes = new Uint8Array(await res.arrayBuffer());
    if (onProgress) onProgress({ phase: 'download', loaded: gzBytes.byteLength, total: gzBytes.byteLength });
  }

  if (onProgress) onProgress({ phase: 'inflate', loaded: gzBytes.byteLength, total: entry.size || 0 });
  const rawBytes = entry.url.endsWith('.gz') ? await gunzipBytes(gzBytes) : gzBytes;

  if (verifyHash && entry.sha256) {
    const actual = await sha256Hex(rawBytes);
    if (actual && actual !== entry.sha256) {
      throw new Error(`Snapshot SHA-256 mismatch: expected ${entry.sha256.slice(0, 12)}, got ${actual.slice(0, 12)}`);
    }
  }

  if (onProgress) onProgress({ phase: 'ready', loaded: rawBytes.byteLength, total: rawBytes.byteLength });
  return rawBytes;
}
