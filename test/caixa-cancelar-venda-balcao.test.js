'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createPdvRuntime}=require('../js/core/pdv-runtime');
const {createLocalServer}=require('../server/local-server');

// Caixa precisa descartar a venda aberta/suspensa no balcao (F4), mas nao pode
// estornar venda concluida sem sales.cancel.
test('Caixa cancela venda aberta e suspensa; venda concluida continua exigindo sales.cancel',async()=>{
  let seq=0;
  const rt=createPdvRuntime({now:()=>new Date(Date.UTC(2026,10,28,12,0,0)+1000*seq++).toISOString(),idFactory:p=>p+'-'+seq++});
  let server;
  try{
    rt.catalog.createUser({id:'cx',username:'cx',name:'Caixa',profileId:'profile-cashier',password:'senha-cash-123'});
    rt.catalog.createUser({id:'ger',username:'ger',name:'Gerente',profileId:'profile-manager',password:'senha-man-123'});
    rt.catalog.upsertProduct({id:'p1',name:'Item',salePriceCents:1000,trackStock:false});
    server=createLocalServer({runtime:rt,host:'127.0.0.1',port:0,token:'t'});
    const addr=await server.start();const base='http://'+addr.host+':'+addr.port;
    const headers={'x-pdv-token':'t','content-type':'application/json'};
    const login=async(u,p)=>{const r=await fetch(base+'/api/v1/auth/login',{method:'POST',headers,body:JSON.stringify({username:u,password:p,terminalId:'PDV-01'})});assert.equal(r.status,200);return(await r.json()).sessionToken;};
    const cx=await login('cx','senha-cash-123');const ger=await login('ger','senha-man-123');
    let n=0;
    const cancel=(id,token)=>fetch(base+'/api/v1/sales/'+id+'/cancel',{method:'POST',headers:{...headers,authorization:'Bearer '+token,'x-mutation-id':'m-'+(n++)},body:JSON.stringify({reason:'Cliente desistiu'})});

    rt.sales.openSale({id:'s-open',saleNumber:'1',terminalId:'PDV-01',operatorId:'cx'});
    rt.sales.addItem('s-open',{productId:'p1',quantity:1});
    assert.equal((await cancel('s-open',cx)).status,200);
    assert.equal(rt.sales.getSale('s-open').status,'CANCELLED');

    rt.sales.openSale({id:'s-susp',saleNumber:'2',terminalId:'PDV-01',operatorId:'cx'});
    rt.sales.addItem('s-susp',{productId:'p1',quantity:1});
    rt.sales.suspendSale('s-susp');
    assert.equal((await cancel('s-susp',cx)).status,200);

    rt.cash.openSession({id:'cs1',terminalId:'PDV-01',operatorId:'cx',initialCashCents:0,actor:{userId:'cx',profileId:'profile-cashier',terminalId:'PDV-01'}});
    rt.sales.openSale({id:'s-done',saleNumber:'3',terminalId:'PDV-01',operatorId:'cx'});
    rt.sales.addItem('s-done',{productId:'p1',quantity:1});
    rt.sales.completeSale('s-done',{payments:[{method:'CASH',amountCents:1000}],actor:{userId:'cx',profileId:'profile-cashier',terminalId:'PDV-01'}});
    assert.equal((await cancel('s-done',cx)).status,403);
    assert.equal(rt.sales.getSale('s-done').status,'COMPLETED');
    assert.equal((await cancel('s-done',ger)).status,200);
  }finally{if(server)await server.stop();rt.close();}
});

test('perfil opcional "Caixa com cancelamento" existe, e editavel, e cancela venda concluida; migracao e idempotente em base existente',async()=>{
  const {runCashierCancelProfileMigration}=require('../js/core/database/canonical-access-migrations');
  let seq=0;
  const rt=createPdvRuntime({now:()=>new Date(Date.UTC(2026,10,28,12,0,0)+1000*seq++).toISOString(),idFactory:p=>p+'-'+seq++});
  let server;
  try{
    // Simula instalacao existente: perfil ainda nao existe e a migracao v37 nao rodou.
    rt.db.prepare("DELETE FROM profile_permissions WHERE profile_id='profile-cashier-cancel'").run();
    rt.db.prepare("DELETE FROM profiles WHERE id='profile-cashier-cancel'").run();
    rt.db.prepare('DELETE FROM schema_migrations WHERE version=37').run();
    runCashierCancelProfileMigration(rt.db);runCashierCancelProfileMigration(rt.db);
    const profile=rt.db.prepare("SELECT * FROM profiles WHERE id='profile-cashier-cancel'").get();
    assert.equal(profile.protected,0);
    const perms=rt.db.prepare("SELECT permission_id FROM profile_permissions WHERE profile_id='profile-cashier-cancel'").all().map(r=>r.permission_id);
    assert.ok(perms.includes('sales.cancel'));
    const cashierPerms=rt.db.prepare("SELECT permission_id FROM profile_permissions WHERE profile_id='profile-cashier'").all().map(r=>r.permission_id);
    assert.ok(!cashierPerms.includes('sales.cancel'),'Caixa padrao nao pode ganhar sales.cancel');
    for(const p of cashierPerms)assert.ok(perms.includes(p),p);

    rt.catalog.createUser({id:'cxc',username:'cxc',name:'Caixa Cancela',profileId:'profile-cashier-cancel',password:'senha-cash-123'});
    rt.catalog.upsertProduct({id:'p1',name:'Item',salePriceCents:1000,trackStock:false});
    rt.cash.openSession({id:'cs1',terminalId:'PDV-01',operatorId:'cxc',initialCashCents:0,actor:{userId:'cxc',profileId:'profile-cashier-cancel',terminalId:'PDV-01'}});
    rt.sales.openSale({id:'s1',saleNumber:'1',terminalId:'PDV-01',operatorId:'cxc'});
    rt.sales.addItem('s1',{productId:'p1',quantity:1});
    rt.sales.completeSale('s1',{payments:[{method:'CASH',amountCents:1000}],actor:{userId:'cxc',profileId:'profile-cashier-cancel',terminalId:'PDV-01'}});
    server=createLocalServer({runtime:rt,host:'127.0.0.1',port:0,token:'t'});
    const addr=await server.start();const base='http://'+addr.host+':'+addr.port;
    const headers={'x-pdv-token':'t','content-type':'application/json'};
    const l=await fetch(base+'/api/v1/auth/login',{method:'POST',headers,body:JSON.stringify({username:'cxc',password:'senha-cash-123',terminalId:'PDV-01'})});
    const token=(await l.json()).sessionToken;
    const r=await fetch(base+'/api/v1/sales/s1/cancel',{method:'POST',headers:{...headers,authorization:'Bearer '+token,'x-mutation-id':'m-x'},body:JSON.stringify({reason:'Lancada por engano'})});
    assert.equal(r.status,200);
    assert.equal(rt.sales.getSale('s1').status,'CANCELLED');
  }finally{if(server)await server.stop();rt.close();}
});
