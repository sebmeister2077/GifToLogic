// Packages the Mindustry mod into mod/build/GifToLogic.zip.
// Usage: npm run package:mod [-- --install]  (--install also copies it into every Mindustry mods folder found, Steam included;
// set MINDUSTRY_MODS_DIR to pick one)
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
add('icon.png');
add('scripts');
// The AGPL asks for a copy of the licence with every distributed copy.
files['LICENSE'] = readFileSync(path.join(root, '..', 'LICENSE'));

const outDir = path.join(root, 'build');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'GifToLogic.zip');
writeFileSync(out, zipSync(files, { level: 9 }));
console.log(`Wrote ${out} (${Object.keys(files).length} files)`);

if (process.argv.includes('--install')) {
  for (const modsDir of modsDirs()) {
    mkdirSync(modsDir, { recursive: true });
    copyFileSync(out, path.join(modsDir, 'GifToLogic.zip'));
    console.log(`Installed to ${modsDir}`);
  }
}

/**
 * MINDUSTRY_MODS_DIR overrides everything. Otherwise every existing install is updated: Steam builds keep their data
 * in steamapps/common/Mindustry/saves, standalone builds in the user data folder.
 */
function modsDirs() {
  if (process.env.MINDUSTRY_MODS_DIR) return [process.env.MINDUSTRY_MODS_DIR];
  const userData =
    process.platform === 'win32'
      ? path.join(process.env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), 'Mindustry')
      : process.platform === 'darwin'
        ? path.join(homedir(), 'Library', 'Application Support', 'Mindustry')
        : path.join(process.env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share'), 'Mindustry');
  const steamRoots =
    process.platform === 'win32'
      ? [path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam')]
      : process.platform === 'darwin'
        ? [path.join(homedir(), 'Library', 'Application Support', 'Steam')]
        : [path.join(homedir(), '.steam', 'steam'), path.join(homedir(), '.local', 'share', 'Steam')];
  const steam = steamRoots.map((r) => path.join(r, 'steamapps', 'common', 'Mindustry', 'saves')).filter((d) => existsSync(d));
  const dirs = [...steam, ...(existsSync(userData) || steam.length === 0 ? [userData] : [])];
  return dirs.map((d) => path.join(d, 'mods'));
}
