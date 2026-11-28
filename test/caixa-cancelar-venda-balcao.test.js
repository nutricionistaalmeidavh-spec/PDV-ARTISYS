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
