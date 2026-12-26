// Builds dist/, the folder to put online: copies the files, then stamps the version.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = path.resolve(process.argv[2] || path.join(root, 'dist'));
const sha = (data, enc) => createHash('sha256').update(data).digest(enc);

fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'web'), dist, { recursive: true });
for (const f of ['analyze.mjs', 'rules.json']) fs.copyFileSync(path.join(root, f), path.join(dist, f));

const all = fs.readdirSync(dist, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => path.relative(dist, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
const read = f => fs.readFileSync(path.join(dist, f));

// The version covers every file, sw.js included, before the stamp goes in.
const version = sha(all.map(f => f + ':' + sha(read(f), 'hex')).join('\n'), 'hex').slice(0, 10);
const stamp = (f, map) => {
  let s = read(f).toString();
  for (const [k, v] of Object.entries(map)) s = s.replaceAll(k, () => v);
  fs.writeFileSync(path.join(dist, f), s);
};
stamp('index.html', { __VERSION__: version });

const files = {};
for (const f of all) {
  if (f === 'sw.js' || f.endsWith('.txt')) continue;
  files[f === 'index.html' ? './' : './' + f] = 'sha256-' + sha(read(f), 'base64');
}
stamp('sw.js', { __VERSION__: version, __FILES__: JSON.stringify(files, null, 2) });
console.log(`Built version ${version} (${Object.keys(files).length} files) in ${dist}`);
