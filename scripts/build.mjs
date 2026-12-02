import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png' };
const assets = {};
for (const name of await fs.readdir(path.join(root, 'web'))) {
  if (!types[path.extname(name)]) continue;
  const bytes = await fs.readFile(path.join(root, 'web', name));
  const binary = path.extname(name) === '.png';
  assets['/' + name] = { body: bytes.toString(binary ? 'base64' : 'utf8'), type: types[path.extname(name)], binary };
}
const provider = await fs.readFile(path.join(root, 'src/metroman.mjs'), 'utf8');
if (/^import\s/m.test(provider) || /^export\s+default/m.test(provider)) throw new Error('Provider must remain dependency-free with named exports');
const worker = (await fs.readFile(path.join(root, 'src/worker.mjs'), 'utf8')).replace(/^import .*from '\.\/metroman\.mjs';\n/m, '').replace('__SITE_ASSETS__', JSON.stringify(assets));
await fs.rm(path.join(root, 'dist'), { recursive: true, force: true });
await fs.mkdir(path.join(root, 'dist/server'), { recursive: true });
await fs.writeFile(path.join(root, 'dist/server/index.js'), provider.replace(/^export\s+/gm, '') + '\n' + worker);
console.log('Built Worker with ' + Object.keys(assets).length + ' assets.');
