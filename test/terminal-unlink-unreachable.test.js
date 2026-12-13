'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const { unlinkUnreachableTerminal }=require('../desktop/data-server-runtime.cjs');
const { loadDataServerConfig }=require('../desktop/data-server-config.cjs');

function setup(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'unlink-'));
  const filePath=path.join(dir,'data-server.json');
  const config={selected:true,mode:'lan-client',serverUrl:'http://192.168.0.10:4174',terminalId:'PDV-02',host:'0.0.0.0',port:4174};
  fs.writeFileSync(filePath,JSON.stringify(config));
  let removed=false;
  return{filePath,config,store:{remove(){removed=true;}},wasRemoved:()=>removed};
}

test('desvincula terminal quando o PC principal não responde',async()=>{
  const ctx=setup();
  const result=await unlinkUnreachableTerminal({filePath:ctx.filePath,currentConfig:ctx.config,credentialStore:ctx.store,fetchImpl:async()=>{throw new Error('fetch failed');}});
  assert.equal(result.unlinked,true);
  assert.equal(ctx.wasRemoved(),true);
  const saved=loadDataServerConfig(ctx.filePath);
  assert.equal(saved.mode,'local');
  assert.equal(saved.selected,false);
  assert.equal(saved.serverUrl,'');
});

test('recusa desvincular quando o PC principal responde',async()=>{
  const ctx=setup();
  await assert.rejects(unlinkUnreachableTerminal({filePath:ctx.filePath,currentConfig:ctx.config,credentialStore:ctx.store,fetchImpl:async()=>({ok:true})}),/está respondendo/);
  assert.equal(ctx.wasRemoved(),false);
  assert.equal(loadDataServerConfig(ctx.filePath).mode,'lan-client');
});

test('recusa em computador que não é terminal',async()=>{
  const ctx=setup();
  await assert.rejects(unlinkUnreachableTerminal({filePath:ctx.filePath,currentConfig:{...ctx.config,mode:'local'},credentialStore:ctx.store,fetchImpl:async()=>{throw new Error('x');}}),/não está ligado/);
});
