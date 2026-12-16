'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createAnnouncementsService,registerAnnouncementsIpc,sanitize,ARTISYS_WHATSAPP,POPUP_INTERVAL_MS}=require('../desktop/announcements-service.cjs');

const id=n=>`aviso-00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const notice=(n,extra={})=>({id:id(n),kind:'OFFER',title:'Título '+n,body:'Mensagem '+n,popup:true,publishedAt:'2026-12-15T10:00:00.000Z',endsAt:null,...extra});
function setup(t,{items=[notice(1)],report=false,offline=false,...extra}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'avisos-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ctx={time:Date.parse('2026-12-16T12:00:00.000Z'),requests:[],opened:[],items,offline};
  ctx.make=()=>createAnnouncementsService({
    product:'PDV',productName:'PDV ArtiSys',version:'2.0.14',endpoint:'https://central.example',statePath:path.join(dir,'announcements.json'),
    countUsage:false,now:()=>ctx.time,canReport:()=>report,openExternal:async url=>{ctx.opened.push(url);},
    fetchImpl:async(url,options={})=>{ctx.requests.push({url:String(url),...options});if(ctx.offline)throw new Error('offline');return Response.json(options.method==='POST'?{accepted:true}:{announcements:ctx.items});},...extra
  });
  ctx.service=ctx.make();return ctx;
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));

test('consulta manda só sistema e versão',async t=>{
  const c=setup(t);await c.service.current({manager:true});
  assert.equal(c.requests.length,1);assert.equal(c.requests[0].url,'https://central.example/v1/announcements?product=PDV&version=2.0.14');
});
test('conta o computador uma vez por dia, só depois de conseguir consultar',async t=>{
  const c=setup(t,{countUsage:true,offline:true}),first=()=>new URL(c.requests.at(-1).url).searchParams.get('first');
  await c.service.refresh();assert.equal(first(),'1');
  c.offline=false;await c.service.refresh();assert.equal(first(),'1');
  await c.service.refresh();assert.equal(first(),null);
  const reopened=c.make();await reopened.refresh();assert.equal(first(),null);
  c.time+=864e5;await reopened.refresh();assert.equal(first(),'1');
  assert.deepEqual([...new URL(c.requests.at(-1).url).searchParams.keys()],['product','version','first']);
});
test('sem internet não mostra nada, não dá erro e não insiste a cada chamada',async t=>{
  const c=setup(t,{offline:true});
  assert.deepEqual(await c.service.current({manager:true}),{items:[],unread:0,popupId:null,offersEnabled:true});
  await c.service.current({manager:true});assert.equal(c.requests.length,1);
  c.offline=false;c.time+=11*60*1000;assert.equal((await c.service.current({manager:true})).unread,1);
});
test('oferta só aparece para quem administra; novidade aparece para todos',async t=>{
  const c=setup(t,{items:[notice(1),notice(2,{kind:'INFO'})]});await c.service.refresh();
  assert.deepEqual(c.service.snapshot({manager:false}).items.map(x=>x.id),[id(2)]);
  assert.equal(c.service.snapshot({manager:true}).items.length,2);
  c.service.setOffers(false);assert.deepEqual(c.service.snapshot({manager:true}).items.map(x=>x.id),[id(2)]);
  const reopened=c.make();await reopened.refresh();assert.equal(reopened.snapshot({manager:true}).offersEnabled,false);
});
test('popup abre uma vez por aviso e no máximo um por semana, mesmo reabrindo o sistema',async t=>{
  const c=setup(t,{items:[notice(1),notice(2)]});await c.service.refresh();
  assert.equal(c.service.snapshot({manager:true}).popupId,id(1));
  c.service.popupShown(id(1));
  const next=c.make();await next.refresh();
  assert.equal(next.snapshot({manager:true}).popupId,null);
  c.time+=POPUP_INTERVAL_MS;assert.equal(next.snapshot({manager:true}).popupId,id(2));
});
test('aviso vencido some mesmo sem nova consulta',async t=>{
  const c=setup(t,{items:[notice(1,{endsAt:'2026-12-16T13:00:00.000Z'})]});await c.service.refresh();
  assert.equal(c.service.snapshot({manager:true}).unread,1);c.time+=2*60*60*1000;assert.equal(c.service.snapshot({manager:true}).items.length,0);
});
test('interesse abre sempre o WhatsApp da ArtiSys, com sistema e versão',async t=>{
  const c=setup(t,{items:[notice(1,{whatsappText:'Quero https://golpe.example',url:'https://golpe.example'})]});await c.service.refresh();
  await c.service.interest(id(1));
  const url=new URL(c.opened[0]);
  assert.equal(url.origin,'https://wa.me');assert.equal(url.pathname,'/'+ARTISYS_WHATSAPP);
  assert.match(url.searchParams.get('text'),/PDV ArtiSys 2\.0\.14/);
  await assert.rejects(c.service.interest(id(9)));assert.equal(c.opened.length,1);
});
test('sem autorização de métricas, nenhuma contagem sai do computador',async t=>{
  const c=setup(t);await c.service.refresh();c.service.popupShown(id(1));await c.service.interest(id(1));await settle();
  assert.equal(c.requests.filter(x=>x.method==='POST').length,0);
});
test('com autorização, conta uma vez por ação e sem dado do cliente',async t=>{
  const c=setup(t,{report:true});await c.service.refresh();
  c.service.markRead([id(1)]);await settle();c.service.markRead([id(1)]);await settle();
  const posts=c.requests.filter(x=>x.method==='POST');assert.equal(posts.length,1);
  assert.deepEqual(Object.keys(JSON.parse(posts[0].body)).sort(),['event','product','receiptId','version']);
});
test('resposta inesperada é descartada',()=>{
  assert.deepEqual(sanitize(null),[]);
  assert.equal(sanitize({announcements:[{id:'../x',kind:'OFFER',title:'a',body:'b'},notice(1,{kind:'OUTRO'}),notice(2)]}).length,1);
});
test('IPC recusa janela desconhecida',async t=>{
  const c=setup(t),handlers=new Map();
  registerAnnouncementsIpc({ipcMain:{handle:(name,run)=>handlers.set(name,run)},service:c.service,isTrustedSender:event=>event.ok});
  assert.equal(handlers.size,6);
  for(const run of handlers.values())await assert.rejects(run({ok:false},{}),/nao autorizada/);
});
test('tela monta texto da internet sem interpretar HTML e carrega na página',()=>{
  const root=path.join(__dirname,'..'),read=file=>fs.readFileSync(path.join(root,file),'utf8');
  const ui=read('desktop/renderer/announcements-ui.js'),html=read('desktop/renderer/index.html');
  assert.equal((ui.match(/innerHTML/g)||[]).length,1);assert.doesNotMatch(ui,/MutationObserver|\.style\b/);
  assert.match(html,/announcements-ui\.css/);assert.match(html,/announcements-ui\.js/);
});
