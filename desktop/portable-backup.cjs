'use strict';

// Backup "de pendrive": levar os dados da loja de um computador para outro
// sem que o cliente precise abrir pastas do sistema.

const fs = require('node:fs');
const path = require('node:path');
const { inspectSqlite, sha256File } = require('../js/core/backup/backup-service');
const { DatabaseSync } = require('../js/core/database/sqlite-runtime');

function portableBackupFileName(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `ArtiSys-backup-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}h${pad(date.getMinutes())}.sqlite`;
}

function countStoreUsers(filePath) {
  let db;
  try {
    db = new DatabaseSync(filePath);
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (!table) return 0;
    return Number(db.prepare('SELECT COUNT(*) AS total FROM users').get()?.total || 0);
  } catch {
    return 0;
  } finally { try { db?.close(); } catch {} }
}

// PC antigo: cria um backup validado e copia para onde o usuário escolheu (pendrive).
function exportPortableBackup({ backups, targetPath } = {}) {
  if (!backups?.createBackup) throw new Error('Faça o backup no PC principal da loja.');
  const target = String(targetPath || '').trim();
  if (!target) throw new Error('Escolha onde salvar o backup.');
  const record = backups.createBackup('pendrive');
  const source = record.filePath || record.file_path;
  fs.copyFileSync(source, target);
  if (sha256File(target) !== sha256File(source)) {
    try { fs.rmSync(target, { force: true }); } catch {}
    throw new Error('A cópia no pendrive não ficou igual ao backup. Tente outro pendrive.');
  }
  return { saved: true, targetPath: target, backupId: record.id, size: fs.statSync(target).size };
}

// PC novo: valida o arquivo escolhido e agenda a restauração para o próximo início,
// usando o mesmo marcador pending-restore.json do restore normal.
function stagePortableRestore({ sourcePath, backupDir, now = () => new Date() } = {}) {
  const source = String(sourcePath || '').trim();
  if (!source || !fs.existsSync(source)) throw new Error('Arquivo de backup não encontrado.');
  if (!backupDir) throw new TypeError('backupDir is required.');
  const inspected = inspectSqlite(source);
  if (!inspected.valid || inspected.schemaVersion <= 0) throw new Error('Este arquivo não é um backup válido do ArtiSys.');
  if (countStoreUsers(source) <= 0) throw new Error('Este backup não tem nenhuma loja configurada.');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = now().toISOString().replace(/[^0-9A-Za-z]+/g, '-').replace(/^-|-$/g, '');
  const backupId = `pendrive-${stamp}`;
  const backupPath = path.join(backupDir, `${backupId}.sqlite`);
  fs.copyFileSync(source, backupPath);
  const sha256 = sha256File(backupPath);
  if (sha256 !== sha256File(source)) {
    try { fs.rmSync(backupPath, { force: true }); } catch {}
    throw new Error('Não foi possível copiar o backup do pendrive. Tente novamente.');
  }
  const marker = { version: 1, backupId, backupPath, sha256, schemaVersion: inspected.schemaVersion, requestedAt: now().toISOString(), requestedBy: null, source: 'pendrive' };
  const markerPath = path.join(backupDir, 'pending-restore.json');
  fs.writeFileSync(`${markerPath}.tmp`, JSON.stringify(marker, null, 2), 'utf8');
  fs.renameSync(`${markerPath}.tmp`, markerPath);
  return { pending: true, backupId, schemaVersion: inspected.schemaVersion };
}

module.exports = { portableBackupFileName, exportPortableBackup, stagePortableRestore, countStoreUsers };
