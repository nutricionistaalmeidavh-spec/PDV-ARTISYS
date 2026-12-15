'use strict';

// Transformar um PC que já foi o principal em terminal.
// O banco antigo nunca é apagado: no próximo início ele é movido para uma pasta
// de arquivo ao lado, e o ArtiSys abre como instalação nova para ser pareado.

const fs = require('node:fs');
const path = require('node:path');

const MARKER = 'pending-terminal-conversion.json';

function requestTerminalConversion({ userData, now = () => new Date() } = {}) {
  if (!userData) throw new TypeError('userData is required.');
  const markerPath = path.join(userData, MARKER);
  fs.writeFileSync(`${markerPath}.tmp`, JSON.stringify({ version: 1, requestedAt: now().toISOString() }, null, 2), 'utf8');
  fs.renameSync(`${markerPath}.tmp`, markerPath);
  return { pending: true };
}

function applyPendingTerminalConversion({ userData, dbPath, now = () => new Date() } = {}) {
  if (!userData || !dbPath) throw new TypeError('userData and dbPath are required.');
  const markerPath = path.join(userData, MARKER);
  if (!fs.existsSync(markerPath)) return { applied: false };
  const stamp = now().toISOString().replace(/[^0-9A-Za-z]+/g, '-').replace(/^-|-$/g, '');
  const archiveDir = path.join(userData, `arquivo-antes-de-terminal-${stamp}`);
  fs.mkdirSync(archiveDir, { recursive: true });
  const moved = [];
  for (const suffix of ['', '-wal', '-shm']) {
    const source = `${dbPath}${suffix}`;
    if (!fs.existsSync(source)) continue;
    fs.renameSync(source, path.join(archiveDir, path.basename(source)));
    moved.push(path.basename(source));
  }
  fs.rmSync(markerPath, { force: true });
  return { applied: true, archiveDir, moved };
}

module.exports = { requestTerminalConversion, applyPendingTerminalConversion, TERMINAL_CONVERSION_MARKER: MARKER };
