/**
 * Backups do banco de dados.
 *  - automático: 1 por dia (guardado ao lado do banco, em /backups), mantém os últimos N dias
 *  - ao finalizar um concurso
 *  - manual: botão "Baixar backup" no painel (administradores)
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { db, DB_FILE } = require('./db');
const { config } = require('./config');

const DIR = path.join(path.dirname(DB_FILE), 'backups');

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function vacuumInto(file) {
  if (fs.existsSync(file)) fs.unlinkSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

function makeBackup(label = 'auto') {
  fs.mkdirSync(DIR, { recursive: true });
  const file = vacuumInto(path.join(DIR, `core-${stamp()}-${label}.db`));
  cleanup();
  return file;
}

/** Cópia temporária para download. */
function backupForDownload() {
  return vacuumInto(path.join(os.tmpdir(), `core-backup-${stamp()}.db`));
}

function cleanup() {
  const limit = Date.now() - config.backupDays * 24 * 60 * 60 * 1000;
  for (const f of fs.readdirSync(DIR)) {
    const full = path.join(DIR, f);
    if (f.endsWith('.db') && fs.statSync(full).mtimeMs < limit) fs.unlinkSync(full);
  }
}

function startDailyBackups() {
  const run = () => {
    try {
      fs.mkdirSync(DIR, { recursive: true });
      const today = stamp().slice(0, 10);
      if (!fs.readdirSync(DIR).some((f) => f.includes(today) && f.endsWith('-auto.db'))) {
        console.log('💾 Backup automático:', path.basename(makeBackup('auto')));
      }
    } catch (err) {
      console.error('Falha no backup automático:', err.message);
    }
  };
  run();
  setInterval(run, 60 * 60 * 1000).unref();
}

module.exports = { makeBackup, backupForDownload, startDailyBackups };
