'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const { requestTerminalConversion, applyPendingTerminalConversion }=require('../desktop/terminal-conversion.cjs');

test('PC antigo vira terminal: banco é arquivado, nunca apagado',()=>{
  const userData=fs.mkdtempSync(path.join(os.tmpdir(),'conv-'));
  const dbPath=path.join(userData,'pdv-artisys.sqlite');
  fs.writeFileSync(dbPath,'dados-da-loja');fs.writeFileSync(`${dbPath}-wal`,'wal');
  assert.equal(applyPendingTerminalConversion({userData,dbPath}).applied,false);
  requestTerminalConversion({userData});
  const result=applyPendingTerminalConversion({userData,dbPath});
  assert.equal(result.applied,true);
  assert.equal(fs.existsSync(dbPath),false);
  assert.equal(fs.readFileSync(path.join(result.archiveDir,'pdv-artisys.sqlite'),'utf8'),'dados-da-loja');
  assert.deepEqual(result.moved.sort(),['pdv-artisys.sqlite','pdv-artisys.sqlite-wal']);
  assert.equal(applyPendingTerminalConversion({userData,dbPath}).applied,false);
});
