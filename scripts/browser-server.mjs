import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

export async function serveBuild() {
  const build = resolve('dist');
  const prefix = '/thundercat-ai/';
  const types = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
    '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const leaf = path.slice(prefix.length) || 'index.html';
    const file = resolve(build, leaf);
    if (!path.startsWith(prefix) || !file.startsWith(build + sep)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const data = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(data);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port + prefix,
    close: () => new Promise(done => server.close(done)),
  };
}
