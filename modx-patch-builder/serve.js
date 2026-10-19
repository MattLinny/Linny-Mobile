// Tiny static file server for local use — Node built-ins only, no dependencies.
//
// Chrome will not load ES modules from file://, and Web MIDI needs a secure context;
// http://localhost counts as one. Usage:  node serve.js [port]   (default 8080)

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8080);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    const relative = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, '');
    const file = resolve(ROOT, relative === '' ? 'index.html' : relative);
    // Stay inside the project folder; never serve dotfiles (.git, .env, …).
    const inside = file === ROOT || file.startsWith(ROOT + sep);
    const hidden = file.slice(ROOT.length).split(sep).some((part) => part.startsWith('.'));
    if (!inside || hidden) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch (err) {
    const missing = err.code === 'ENOENT' || err.code === 'EISDIR';
    res.writeHead(missing ? 404 : 500).end(missing ? 'Not found' : 'Server error');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`MODX Patch Builder: http://localhost:${PORT}  (Ctrl+C to stop)`);
});
