'use strict';
/** The website installs ONLY the root package.json. Everything an api/ route loads must be listed there. */
const fs = require('fs'), path = require('path'), { builtinModules } = require('module');
const root = path.join(__dirname, '../..');
const deps = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies));
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const seen = new Set(), bad = [], queue = walk(path.join(root, 'api')).filter(f => f.endsWith('.js'));
while (queue.length) {
  const file = queue.pop();
  if (seen.has(file)) continue;
  seen.add(file);
  const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  for (const m of code.matchAll(/(?:require\(|import\(|from\s+)\s*['"]([^'"]+)['"]/g)) {
    const name = m[1];
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(file), name);
      const hit = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
      if (hit && hit.endsWith('.js')) queue.push(hit);
    } else {
      const pkg = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
      if (!deps.has(pkg) && !builtinModules.includes(pkg.replace(/^node:/, ''))) bad.push(`${path.relative(root, file)} needs "${pkg}"`);
    }
  }
}
if (bad.length) { bad.forEach(b => console.log('FAIL', b)); console.log(`FAILED ${bad.length}`); process.exit(1); }
console.log(`OK: api-deps, ${seen.size} files load only listed packages`);
