const pseudoInput = document.getElementById('pseudo');
const ramInput = document.getElementById('ram');
const ramValue = document.getElementById('ram-value');
const playBtn = document.getElementById('btn-play');
const statusText = document.getElementById('status-text');
const progressBar = document.getElementById('progress-bar');

document.getElementById('btn-min').addEventListener('click', () => window.launcher.minimize());
document.getElementById('btn-close').addEventListener('click', () => window.launcher.close());

function updateRamLabel() {
  ramValue.textContent = `${ramInput.value} Go`;
}

(async () => {
  const { settings, config, version } = await window.launcher.getInit();

  ramInput.min = config.ram.min;
  ramInput.max = config.ram.max;
  ramInput.value = settings.ram || config.ram.default;
  pseudoInput.value = settings.pseudo || '';

  document.getElementById('server-addr').textContent = `${config.server.host}:${config.server.port}`;
  document.getElementById('mc-version').textContent = config.minecraftVersion;
  document.getElementById('launcher-version').textContent = `v${version}`;
  updateRamLabel();
})();

// Sauvegarde automatique du pseudo et de la RAM
let saveTimer = null;
function autoSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    window.launcher.saveSettings({
      pseudo: pseudoInput.value.trim(),
      ram: Number(ramInput.value)
    });
  }, 300);
}
pseudoInput.addEventListener('input', autoSave);
ramInput.addEventListener('input', () => {
  updateRamLabel();
  autoSave();
});

playBtn.addEventListener('click', () => {
  window.launcher.launch({
    pseudo: pseudoInput.value.trim(),
    ram: Number(ramInput.value)
  });
});

window.launcher.onStatus(({ text, percent }) => {
  statusText.textContent = text;
  if (percent !== null) progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
});

window.launcher.onLaunchState(({ running }) => {
  playBtn.disabled = running;
  playBtn.textContent = running ? '...' : 'JOUER';
  pseudoInput.disabled = running;
  ramInput.disabled = running;
});

window.launcher.onLauncherUpdate(({ text, percent }) => {
  statusText.textContent = text;
  if (percent !== null) {
    progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }
});

