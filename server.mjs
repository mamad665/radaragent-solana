// Local dev/screenshot server: serves the app and proxies CoinGecko + Solana RPC
// server-side (the VM's Chromium cannot reach the internet directly).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/cg/')) {
      const target = `https://api.coingecko.com/api/v3${url.pathname.slice(3)}${url.search}`;
      const r = await fetch(target, { headers: { accept: 'application/json' } });
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(await r.text());
      return;
    }
    if (url.pathname === '/rpc') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        const r = await fetch('https://api.mainnet-beta.solana.com', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body,
        });
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(await r.text());
      });
      return;
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const data = await readFile(join(root, file));
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(String(e));
  }
}).listen(8791, () => console.log('radaragent dev server on http://localhost:8791'));
