// Génère manifest.json (SHA256) à partir de server-files/ puis pousse sur GitHub.
// Utilisation : npm run update
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const ROOT = __dirname;
const SERVER_FILES = path.join(ROOT, 'server-files');
const FOLDERS = ['mods', 'resourcepacks', 'config/rezeromod/vosk-model-fr'];
const MANIFEST = path.join(ROOT, 'manifest.json');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(dir, base) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else if (entry.name !== '.gitkeep') out.push(full);
  }
  return out;
}

function run(cmd) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
}

// 1. Génération du manifest
const files = [];
for (const folder of FOLDERS) {
  const dir = path.join(SERVER_FILES, folder);
  fs.mkdirSync(dir, { recursive: true });
  for (const full of walk(dir, SERVER_FILES)) {
    const rel = path.relative(SERVER_FILES, full).split(path.sep).join('/');
    files.push({ path: rel, sha256: sha256(full), size: fs.statSync(full).size });
  }
}
files.sort((a, b) => a.path.localeCompare(b.path));

fs.writeFileSync(
  MANIFEST,
  JSON.stringify({ generatedAt: new Date().toISOString(), files }, null, 2)
);
console.log(`manifest.json généré : ${files.length} fichier(s).`);

// 2. Push GitHub
try {
  run('git add .');
  try {
    run(`git commit -m "Update server-files ${new Date().toISOString()}"`);
  } catch {
    console.log('Rien de nouveau à committer.');
  }
  run('git push');
  console.log('Publication terminée : les joueurs recevront les mises à jour au prochain lancement.');
} catch (err) {
  console.error('Erreur Git. Vérifie que le dépôt est initialisé et le remote configuré.');
  process.exit(1);
}

