'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createD1}=require('./support/d1-sqlite.cjs');

const ORIGIN='https://central.example';
async function setup(){
  const {handleRequest}=await import('../cloudflare/account/src/worker.mjs');
  const env={artisys:createD1(),ADMIN_TOKEN:'admin-test'};
  const call=(path,{method='GET',body,cookie,headers={}}={})=>handleRequest(new Request(ORIGIN+path,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})}),env);
  const login=await call('/v1/admin/session',{method:'POST',body:{token:'admin-test'}});
  return {call,cookie:String(login.headers.get('set-cookie')).split(';')[0]};
}
const future=()=>new Date(Date.now()+10*864e5).toISOString().slice(0,10);
const offer=(extra={})=>({kind:'OFFER',title:'Título de teste',body:'Mensagem de teste',products:['PDV'],endsOn:future(),...extra});
const create=async({call,cookie},input)=>(await (await call('/v1/admin/announcements',{method:'POST',cookie,body:input})).json()).id;
const status=({call,cookie},id,value)=>call('/v1/admin/announcements/'+id,{method:'PATCH',cookie,body:{status:value}});
const list=async({call},product='PDV',version='2.0.14')=>(await (await call(`/v1/announcements?product=${product}&version=${version}`)).json()).announcements;

test('painel e API administrativa exigem sessão',async()=>{
  const c=await setup();
  const page=await c.call('/admin/avisos');
  assert.equal(page.status,303);assert.equal(page.headers.get('location'),ORIGIN+'/admin');
  for(const method of ['GET','POST'])assert.equal((await c.call('/v1/admin/announcements',{method,body:method==='POST'?offer():undefined})).status,401);
  assert.equal((await c.call('/v1/admin/announcements',{method:'POST',cookie:c.cookie,body:offer(),headers:{origin:'https://outro.example'}})).status,403);
  const open=await c.call('/admin/avisos',{cookie:c.cookie});
  assert.equal(open.status,200);assert.match(open.headers.get('content-security-policy'),/script-src 'nonce-/);
  assert.match(await (await c.call('/admin',{cookie:c.cookie})).text(),/href="\/admin\/avisos"/);
});

test('aviso só chega ao cliente depois de publicado, e sai quando pausado',async()=>{
  const c=await setup(),id=await create(c,offer());
  assert.equal((await list(c)).length,0);
  assert.equal((await status(c,id,'ACTIVE')).status,200);
  const [item]=await list(c);
  assert.equal(item.id,id);assert.equal(item.popup,true);
  assert.deepEqual(Object.keys(item).sort(),['body','endsAt','id','kind','popup','publishedAt','title','whatsappText']);
  await status(c,id,'PAUSED');
  assert.equal((await list(c)).length,0);
});

test('filtra por sistema e por versão mínima',async()=>{
  const c=await setup(),id=await create(c,offer({products:['PDV','OFICINA'],minVersion:'2.0.14'}));
  await status(c,id,'ACTIVE');
  assert.equal((await list(c,'PDV','2.0.13')).length,0);
  assert.equal((await list(c,'PDV','2.0.14')).length,1);
  assert.equal((await list(c,'PDV','2.1.0')).length,1);
  assert.equal((await list(c,'OFICINA','3.0.0')).length,1);
  assert.equal((await list(c,'PETSHOP','3.0.0')).length,0);
  assert.equal((await c.call('/v1/announcements?product=OUTRO&version=1.0.0')).status,400);
});

test('aceita os PDVs que não usam a Central para licença',async()=>{
  const c=await setup(),id=await create(c,offer({products:['PDV_NEXUS','PDV_PLUS']}));
  await status(c,id,'ACTIVE');
  assert.equal((await list(c,'PDV_NEXUS','2.0.9')).length,1);
  assert.equal((await list(c,'PDV_PLUS','0.6.8')).length,1);
  assert.equal((await list(c,'PDV_NEXUS_2','2.0.9')).length,0);
});

test('valida o conteúdo e exige data final em oferta',async()=>{
  const c=await setup();
  for(const bad of [{title:''},{body:'x'.repeat(281)},{products:[]},{products:['OUTRO']},{products:['toString']},{minVersion:'2'},{endsOn:''},{endsOn:'2020-01-01'},{kind:'OUTRO'}])
    assert.equal((await c.call('/v1/admin/announcements',{method:'POST',cookie:c.cookie,body:offer(bad)})).status,400,JSON.stringify(bad));
  assert.equal((await c.call('/v1/admin/announcements',{method:'POST',cookie:c.cookie,body:{kind:'INFO',title:'Dica de uso',body:'Mensagem',products:['PDV']}})).status,201);
});

test('data final vale até o fim do dia no horário de Brasília',async()=>{
  const {normalizeAnnouncement}=await import('../cloudflare/account/src/announcements.mjs');
  const now=new Date('2026-12-21T01:30:00.000Z');// 22h30 de 20/12 em Brasília
  assert.equal(normalizeAnnouncement(offer({endsOn:'2026-12-20'}),now).endsAt,'2026-12-21T02:59:59.999Z');
  assert.throws(()=>normalizeAnnouncement(offer({endsOn:'2026-12-19'}),now),/já passou/);
});

test('conta cada recibo uma vez e só para aviso no ar',async()=>{
  const c=await setup(),id=await create(c,offer()),receiptId=randomUUID();
  const send=(event,extra={})=>c.call(`/v1/announcements/${id}/events`,{method:'POST',body:{event,product:'PDV',version:'2.0.14',receiptId,...extra}});
  assert.equal((await send('VIEW')).status,404);
  await status(c,id,'ACTIVE');
  assert.equal((await send('VIEW')).status,202);await send('VIEW');await send('INTEREST');
  await send('VIEW',{receiptId:randomUUID()});
  assert.equal((await send('OUTRO')).status,400);
  assert.equal((await send('VIEW',{receiptId:'cliente@empresa.com'})).status,400);
  assert.equal((await send('VIEW',{product:'PETSHOP'})).status,404);
  const [item]=(await (await c.call('/v1/admin/announcements',{cookie:c.cookie})).json()).announcements;
  assert.equal(item.views,2);assert.equal(item.interested,1);assert.equal(item.status,'ACTIVE');
});

test('apaga rascunho, mas preserva aviso já publicado',async()=>{
  const c=await setup(),draft=await create(c,offer()),sent=await create(c,offer());
  await status(c,sent,'ACTIVE');
  const remove=id=>c.call('/v1/admin/announcements/'+id,{method:'DELETE',cookie:c.cookie});
  assert.equal((await remove(draft)).status,200);assert.equal((await remove(sent)).status,409);
});

test('conta versões por dia sem identificar o computador',async()=>{
  const c=await setup(),get=query=>c.call('/v1/announcements?'+query);
  for(const q of ['product=PDV&version=2.0.22','product=PDV&version=2.0.23&first=1','product=PDV&version=2.0.23&first=1','product=PDV&version=2.0.23','product=PDV&version=2.0.9&first=1','product=POSPDV&version=2.0.2&first=1'])assert.equal((await get(q)).status,200);
  assert.equal((await c.call('/v1/admin/announcements/usage')).status,401);
  const {today,versions}=await (await c.call('/v1/admin/announcements/usage',{cookie:c.cookie})).json();
  assert.deepEqual(versions,[
    {product:'PDV',version:'2.0.23',today:2,bestDay:2,queries:3,lastDay:today},
    {product:'PDV',version:'2.0.22',today:0,bestDay:0,queries:1,lastDay:today},
    {product:'PDV',version:'2.0.9',today:1,bestDay:1,queries:1,lastDay:today},
    {product:'POSPDV',version:'2.0.2',today:1,bestDay:1,queries:1,lastDay:today}]);
});

test('versões inventadas não enchem a tabela nem bloqueiam as reais',async()=>{
  const c=await setup();
  for(let i=0;i<70;i++)assert.equal((await c.call(`/v1/announcements?product=PDV&version=9.0.${i}&first=1`)).status,200);
  await c.call('/v1/announcements?product=PDV&version=9.0.0&first=1');
  const {versions}=await (await c.call('/v1/admin/announcements/usage',{cookie:c.cookie})).json();
  assert.equal(versions.length,60);assert.equal(versions.find(x=>x.version==='9.0.0').today,2);
});

test('falha na contagem não impede a entrega dos avisos',async()=>{
  const {handleAnnouncements}=await import('../cloudflare/account/src/announcements.mjs');
  const {createD1:make}=require('./support/d1-sqlite.cjs'),db=make();
  const broken={prepare:sql=>{if(sql.includes('INTO announcement_usage'))throw new Error('sem cota');return db.prepare(sql);}};
  const url=new URL(ORIGIN+'/v1/announcements?product=PDV&version=2.0.23&first=1');
  const r=await handleAnnouncements(new Request(url),{artisys:broken},url,{});
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{announcements:[]});
});
