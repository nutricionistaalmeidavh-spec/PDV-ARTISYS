'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const { DatabaseSync }=require('node:sqlite');
const { exportPortableBackup, stagePortableRestore, portableBackupFileName }=require('../desktop/portable-backup.cjs');
const { applyPendingRestore }=require('../js/core/backup/pending-restore');

function makeStoreDb(file,{users=1}={}){
  const db=new DatabaseSync(file);
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT); INSERT INTO schema_migrations VALUES(42,'x','now'); CREATE TABLE users(id TEXT); CREATE TABLE sales(id TEXT); INSERT INTO sales VALUES('venda-fiado-1');`);
  for(let i=0;i<users;i+=1)db.prepare('INSERT INTO users VALUES(?)').run(`u${i}`);
  db.close();
}
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'pendrive-'));

test('PC antigo -> pendrive -> PC novo restaura a mesma loja',()=>{
  const oldPc=tmp(),pendrive=tmp(),newPc=tmp();
  const oldBackup=path.join(oldPc,'b.sqlite');makeStoreDb(oldBackup);
  const target=path.join(pendrive,portableBackupFileName(new Date(2026,11,13,9,5)));
  assert.match(path.basename(target),/^ArtiSys-backup-2026-12-13-09h05\.sqlite$/);
  const saved=exportPortableBackup({backups:{createBackup:()=>({id:'b',filePath:oldBackup})},targetPath:target});
  assert.equal(saved.saved,true);

  const backupDir=path.join(newPc,'backups');const dbPath=path.join(newPc,'pdv-artisys.sqlite');
  makeStoreDb(dbPath,{users:0}); // instalação recém-criada, vazia
  const staged=stagePortableRestore({sourcePath:target,backupDir});
  assert.equal(staged.pending,true);
  const applied=applyPendingRestore({dbPath,backupDir});
  assert.equal(applied.applied,true);
  const db=new DatabaseSync(dbPath);
  assert.equal(db.prepare('SELECT id FROM sales').get().id,'venda-fiado-1');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,1);
  db.close();
});

test('recusa arquivo que não é backup do ArtiSys',()=>{
  const dir=tmp();const file=path.join(dir,'foto.sqlite');fs.writeFileSync(file,'não é sqlite');
  assert.throws(()=>stagePortableRestore({sourcePath:file,backupDir:path.join(dir,'b')}),/não é um backup válido/);
  assert.equal(fs.existsSync(path.join(dir,'b','pending-restore.json')),false);
});

test('recusa backup sem loja configurada',()=>{
  const dir=tmp();const file=path.join(dir,'vazio.sqlite');makeStoreDb(file,{users:0});
  assert.throws(()=>stagePortableRestore({sourcePath:file,backupDir:path.join(dir,'b')}),/nenhuma loja/);
});
