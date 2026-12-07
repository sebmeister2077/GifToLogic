// Packages the Mindustry mod into mod/build/GifToLogic.zip.
// Usage: npm run package:mod [-- --install]  (--install also copies it into the Mindustry mods folder)
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = path.dirname(fileURLToPath(import.meta.url));
const files = {};
const add = (rel) => {
  const full = path.join(root, rel);
  if (statSync(full).isDirectory()) for (const f of readdirSync(full)) add(path.join(rel, f));
  else files[rel.split(path.sep).join('/')] = readFileSync(full);
};
add('mod.json');
add('scripts');

const outDir = path.join(root, 'build');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'GifToLogic.zip');
writeFileSync(out, zipSync(files, { level: 9 }));
console.log(`Wrote ${out} (${Object.keys(files).length} files)`);

if (process.argv.includes('--install')) {
  const modsDir =
    process.platform === 'win32'
      ? path.join(process.env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), 'Mindustry', 'mods')
      : process.platform === 'darwin'
        ? path.join(homedir(), 'Library', 'Application Support', 'Mindustry', 'mods')
        : path.join(process.env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share'), 'Mindustry', 'mods');
  if (!existsSync(modsDir)) mkdirSync(modsDir, { recursive: true });
  copyFileSync(out, path.join(modsDir, 'GifToLogic.zip'));
  console.log(`Installed to ${modsDir}`);
}
