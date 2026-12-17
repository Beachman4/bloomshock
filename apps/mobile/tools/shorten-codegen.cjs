const { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');

const [cmakeFile, aliases] = process.argv.slice(2);
const original = readFileSync(cmakeFile, 'utf8');
mkdirSync(aliases, { recursive: true });
let binaryDir = 0;
const shortened = original.replace(/(add_subdirectory\(")([^"]+)("\s+)\w+\)/g, (line, before, source, after) => {
  const match = source.match(/^(.*\/node_modules\/\.pnpm\/[^/]+\/node_modules\/(?:@[^/]+\/)?[^/]+)(\/.*)$/);
  if (!match) return line;
  const [, packageRoot, relative] = match;
  const name = createHash('sha256').update(packageRoot).digest('hex').slice(0, 12);
  const alias = path.join(aliases, name);
  // Alias the package so CMake paths to sibling directories still resolve.
  if (!existsSync(alias) && !lstatSync(alias, { throwIfNoEntry: false })) {
    symlinkSync(path.resolve(packageRoot), alias, 'junction');
  }
  // The generated binary directory name also contributes to Ninja's object paths.
  return before + alias.replaceAll('\\', '/') + relative + after + `j${binaryDir++})`;
});
if (shortened !== original) writeFileSync(cmakeFile, shortened);
