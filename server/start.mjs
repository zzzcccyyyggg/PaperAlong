import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApi, modelConfig } from './assist.mjs';
import { makeProjectApi } from './projects.mjs';

try {
  process.loadEnvFile();
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const root = fileURLToPath(new URL('../dist', import.meta.url));
const api = makeProjectApi(makeApi(modelConfig()));
const types = {
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';
if (!['127.0.0.1', '0.0.0.0'].includes(host)) throw Error('HOST 须为 127.0.0.1 或 0.0.0.0。');
const publicHost = api.origin && new URL(api.origin).host;
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self' blob:; font-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'",
  );
  const local = /^(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$/u.test(req.headers.host ?? '');
  if (
    !(publicHost && req.headers.host === publicHost) &&
    !(local && (!publicHost || req.url === '/api/health'))
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (req.url.startsWith('/api/')) return api(req, res);
  try {
    const raw = decodeURIComponent(req.url.split('?')[0]);
    const file = resolve(root, '.' + (raw === '/' ? '/index.html' : raw));
    const type = types[extname(file)];
    if (!file.startsWith(root + sep) || !type || !['HEAD', 'GET'].includes(req.method)) throw Error();
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': file.startsWith(resolve(root, 'assets') + sep)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
server.listen(port, host, () =>
  console.log('PaperAlong · http://' + host + ':' + server.address().port),
);
