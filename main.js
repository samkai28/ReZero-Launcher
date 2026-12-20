const { app, BrowserWindow, ipcMain } = require('electron');
const { autoUpdater } = require('electron-updater');
const { Client, Authenticator } = require('minecraft-launcher-core');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const config = require('./config.json');

const GAME_ROOT = path.join(app.getPath('appData'), config.gameFolderName);
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const SYNC_FOLDERS = ['mods', 'resourcepacks', 'config/rezeromod/vosk-model-fr'];

let mainWindow = null;
let isLaunching = false;

/* ------------------------------ Settings ------------------------------ */

function loadSettings() {
  const defaults = { pseudo: '', ram: config.ram.default };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
  } catch {
    return defaults;
  }
}

function saveSettings(data) {
  const merged = { ...loadSettings(), ...data };
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2));
  return merged;
}

/* ------------------------------ Helpers UI ------------------------------ */

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function status(text, percent) {
  send('status', { text, percent: typeof percent === 'number' ? percent : null });
}

/* ------------------------------ Réseau / fichiers ------------------------------ */

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  return res.json();
}

async function downloadFile(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buffer);
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function listFilesRecursive(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/* ------------------------------ Fabric ------------------------------ */

async function resolveLoaderVersion() {
  const mc = config.minecraftVersion;
  if (config.fabricLoaderVersion && config.fabricLoaderVersion !== 'latest') {
    return config.fabricLoaderVersion;
  }
  try {
    const list = await fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${mc}`);
    const stable = list.find((l) => l.loader.stable) || list[0];
    return stable.loader.version;
  } catch (err) {
    // Hors-ligne : on réutilise un Fabric déjà installé pour cette version
    const versionsDir = path.join(GAME_ROOT, 'versions');
    const existing = fs.existsSync(versionsDir)
      ? fs.readdirSync(versionsDir).filter((d) => d.startsWith('fabric-loader-') && d.endsWith(`-${mc}`))
      : [];
    if (existing.length) {
      return existing.sort().pop().replace('fabric-loader-', '').replace(`-${mc}`, '');
    }
    throw new Error(`Impossible de trouver Fabric pour Minecraft ${mc} : ${err.message}`);
  }
}

/* ------------------------------ Java (runtime isolé) ------------------------------ */

async function ensureJava() {
  const major = config.javaVersion || 25;
  const dir = path.join(GAME_ROOT, 'runtime', `java-${major}`);
  const find = () =>
    listFilesRecursive(dir).find((f) => f.toLowerCase().endsWith('bin/java.exe'));

  let exe = find();
  if (!exe) {
    status(`Téléchargement de Java ${major}...`, 3);
    fs.mkdirSync(dir, { recursive: true });
    const zipPath = path.join(dir, 'java.zip');
    const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/windows/x64/jre/hotspot/normal/eclipse`;
    await downloadFile(url, zipPath);
    status(`Installation de Java ${major}...`, 6);
    execFileSync('tar', ['-xf', zipPath, '-C', dir]);
    fs.unlinkSync(zipPath);
    exe = find();
    if (!exe) throw new Error(`Java ${major} introuvable après installation.`);
  }
  return path.join(dir, ...exe.split('/'));
}

async function ensureFabric() {
  const mc = config.minecraftVersion;
  const loader = await resolveLoaderVersion();
  const versionId = `fabric-loader-${loader}-${mc}`;
  const versionDir = path.join(GAME_ROOT, 'versions', versionId);
  const jsonPath = path.join(versionDir, `${versionId}.json`);

  if (!fs.existsSync(jsonPath)) {
    status('Installation de Fabric Loader...', 5);
    const url = `https://meta.fabricmc.net/v2/versions/loader/${mc}/${loader}/profile/json`;
    const profile = await fetchJson(url);
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(profile, null, 2));
  }
  return versionId;
}

/* ------------------------------ Synchronisation GitHub ------------------------------ */

function rawUrl(relPath) {
  const { owner, repo, branch } = config.github;
  const encoded = relPath.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${encoded}`;
}

async function syncFiles() {
  for (const folder of SYNC_FOLDERS) {
    fs.mkdirSync(path.join(GAME_ROOT, folder), { recursive: true });
  }

  status('Vérification des mods et resource packs...', 8);
  let manifest;
  try {
    manifest = await fetchJson(`${rawUrl('manifest.json')}?t=${Date.now()}`);
  } catch (err) {
    status('Manifest introuvable, synchronisation ignorée.', 10);
    console.error('Manifest:', err.message);
    return;
  }

  const files = manifest.files || [];
  const expected = new Set(files.map((f) => f.path));

  // 1. Suppression des fichiers obsolètes
  for (const folder of SYNC_FOLDERS) {
    const local = listFilesRecursive(path.join(GAME_ROOT, folder));
    for (const rel of local) {
      const key = `${folder}/${rel}`;
      if (!expected.has(key)) {
        fs.unlinkSync(path.join(GAME_ROOT, folder, ...rel.split('/')));
        status(`Suppression : ${key}`);
      }
    }
  }

  // 2. Téléchargement des fichiers nouveaux ou modifiés
  const toDownload = [];
  for (const f of files) {
    const dest = path.join(GAME_ROOT, ...f.path.split('/'));
    if (!fs.existsSync(dest) || (await sha256File(dest)) !== f.sha256) {
      toDownload.push({ ...f, dest });
    }
  }

  for (let i = 0; i < toDownload.length; i++) {
    const f = toDownload[i];
    const pct = 10 + Math.round(((i + 1) / toDownload.length) * 20);
    status(`Téléchargement (${i + 1}/${toDownload.length}) : ${path.basename(f.path)}`, pct);
    await downloadFile(rawUrl(`server-files/${f.path}`), f.dest);
    const actual = await sha256File(f.dest);
    if (actual !== f.sha256) {
      fs.unlinkSync(f.dest);
      throw new Error(`Signature SHA256 invalide pour ${f.path}`);
    }
  }

  status('Mods et resource packs à jour.', 30);
}

/* ------------------------------ Lancement du jeu ------------------------------ */

async function launchGame({ pseudo, ram }) {
  if (isLaunching) return;
  isLaunching = true;
  send('launch-state', { running: true });

  try {
    const cleanPseudo = String(pseudo || '').trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(cleanPseudo)) {
      throw new Error('Pseudo invalide (3 à 16 caractères : lettres, chiffres, _).');
    }
    const ramGo = Math.min(config.ram.max, Math.max(config.ram.min, Number(ram) || config.ram.default));
    saveSettings({ pseudo: cleanPseudo, ram: ramGo });

    fs.mkdirSync(GAME_ROOT, { recursive: true });

    const fabricId = await ensureFabric();
    await syncFiles();

    const javaPath = await ensureJava();
    const launcher = new Client();
    const auth = await Authenticator.getAuth(cleanPseudo);
    const { host, port } = config.server;

    const opts = {
      authorization: auth,
      root: GAME_ROOT,
      version: {
        number: config.minecraftVersion,
        type: 'release',
        custom: fabricId
      },
      memory: {
        max: `${ramGo}G`,
        min: '2G'
      },
      javaPath,
      quickPlay: {
        type: 'multiplayer',
        identifier: `${host}:${port}`
      },
      overrides: {
        detached: false
      }
    };

    launcher.on('progress', (e) => {
      if (e && e.total) {
        const pct = 30 + Math.round((e.task / e.total) * 65);
        status(`Téléchargement Minecraft : ${e.type || 'fichiers'} (${e.task}/${e.total})`, pct);
      }
    });
    launcher.on('download-status', (e) => {
      if (e && e.total) {
        const pct = 30 + Math.round((e.current / e.total) * 65);
        status(`Téléchargement : ${e.name || ''}`, Math.min(pct, 95));
      }
    });
    launcher.on('debug', (m) => console.log('[MCLC]', m));
    launcher.on('data', (m) => console.log('[MC]', String(m)));
    launcher.on('close', (code) => {
      isLaunching = false;
      send('launch-state', { running: false });
      status(code === 0 ? 'Jeu fermé. Prêt à rejouer !' : `Le jeu s'est arrêté (code ${code}).`, 0);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
    });

    status('Lancement de Minecraft...', 96);
    const proc = await launcher.launch(opts);
    if (!proc) throw new Error('Échec du démarrage du processus Java (Java installé ?).');

    status('Minecraft démarre, connexion au serveur...', 100);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    }, 4000);
  } catch (err) {
    console.error(err);
    isLaunching = false;
    send('launch-state', { running: false });
    status(`Erreur : ${err.message}`, 0);
  }
}

/* ------------------------------ Auto-update du launcher ------------------------------ */

let updaterStarted = false;

function setupAutoUpdater() {
  if (!app.isPackaged || updaterStarted) return;
  updaterStarted = true;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('checking-for-update', () => {
    send('launcher-update', { text: 'Recherche de mise à jour du launcher...', percent: null });
  });
  autoUpdater.on('update-available', (info) => {
    send('launcher-update', { text: `Mise à jour ${info.version} trouvée, téléchargement...`, percent: 0 });
  });
  autoUpdater.on('download-progress', (progress) => {
    const percent = Math.round(progress.percent);
    send('launcher-update', { text: `Téléchargement de la mise à jour : ${percent}%`, percent });
  });
  autoUpdater.on('update-downloaded', (info) => {
    send('launcher-update', { text: `Mise à jour ${info.version} prête. Redémarrage...`, percent: 100 });
    setTimeout(() => autoUpdater.quitAndInstall({ isSilent: true, isForceRunAfter: true }), 1200);
  });
  autoUpdater.on('update-not-available', () => {
    send('launcher-update', { text: 'Launcher à jour.', percent: null });
  });
  autoUpdater.on('error', (err) => {
    console.error('AutoUpdater:', err);
    send('launcher-update', { text: 'Mise à jour indisponible. Tu peux continuer.', percent: null });
  });

  autoUpdater.checkForUpdates().catch((err) => console.error('Erreur updater:', err));
}
/* ------------------------------ Fenêtre ------------------------------ */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 600,
    frame: false,
    resizable: false,
    backgroundColor: '#0a0612',
    title: config.launcherName,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');
  mainWindow.webContents.on('did-finish-load', setupAutoUpdater);
}

ipcMain.handle('get-init', () => ({
  settings: loadSettings(),
  config: {
    name: config.launcherName,
    ram: config.ram,
    server: config.server,
    minecraftVersion: config.minecraftVersion
  },
  version: app.getVersion()
}));
ipcMain.handle('save-settings', (_e, data) => saveSettings(data));
ipcMain.handle('launch', (_e, data) => launchGame(data));
ipcMain.on('window-minimize', () => mainWindow && mainWindow.minimize());
ipcMain.on('window-close', () => mainWindow && mainWindow.close());

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());


