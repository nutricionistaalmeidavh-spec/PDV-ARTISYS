// Avisos da ArtiSys exibidos dentro dos sistemas desktop.
// A leitura pública não recebe nem guarda e-mail, licença ou identificador da instalação.
import {announcementsPage} from './announcements-ui.mjs';

export const ANNOUNCEMENT_PRODUCTS=Object.freeze({
  PDV:'PDV ArtiSys',
  PDV_NEXUS:'PDV Nexus',
  PDV_PLUS:'PDV Plus',
  OFICINA:'ArtiSys Oficina',
  ALMOXARIFADO:'ArtiSys Almoxarifado',
  PETSHOP:'PetShop ArtiSys',
  LOJA_ROUPAS:'Loja Roupas',
  PDV_NEXUS_2:'PDV Nexus 2.0',
  POSPDV:'POSPDV ArtiSys',
  MARKETPDV:'MarketPDV',
  NUTRIWAY:'NutriWay',
  WPPPROSPECTOR:'CRM WhatsApp Prospector'
});
const KINDS=['OFFER','INFO'];
const STATUSES=['DRAFT','ACTIVE','PAUSED'];
const EVENTS=['VIEW','DISMISS','INTEREST'];
const MAX_RECEIPTS=60000;
const PUBLIC_LIMIT=20;
const USAGE_VERSIONS_PER_DAY=60;
const USAGE_DAYS=30;
const USAGE_KEEP_DAYS=400;

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const fail=message=>Object.assign(new Error(message),{statusCode:400});
const changes=result=>Number(result?.meta?.changes||0);
const idValid=value=>/^aviso-[a-f0-9-]{36}$/.test(String(value||''));
const uuidValid=value=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(String(value||''));

export function parseVersion(value){
  const match=/^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:[-+].*)?$/.exec(String(value||'').trim());
  return match?match.slice(1).map(Number):null;
}
export function versionAtLeast(current,minimum){
  if(!minimum)return true;
  const a=parseVersion(current),b=parseVersion(minimum);
  if(!a||!b)return false;
  for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];
  return true;
}

function text(value,{label,min=0,max}){
  const out=String(value??'').replace(/\r\n/g,'\n').trim();
  if(out.length<min)throw fail(`${label}: preencha este campo.`);
  if(out.length>max)throw fail(`${label}: use no máximo ${max} caracteres.`);
  return out;
}

export function normalizeAnnouncement(input={},now=new Date()){
  const kind=String(input.kind||'').toUpperCase();
  if(!KINDS.includes(kind))throw fail('Escolha se o aviso é oferta ou informação.');
  const products=[...new Set((Array.isArray(input.products)?input.products:[]).map(x=>String(x).toUpperCase()))];
  if(!products.length)throw fail('Escolha pelo menos um sistema.');
  if(products.some(x=>!Object.hasOwn(ANNOUNCEMENT_PRODUCTS,x)))throw fail('Sistema desconhecido.');
  const minVersion=String(input.minVersion||'').trim().replace(/^v/,'');
  if(minVersion&&!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(minVersion))throw fail('Versão mínima: use o formato 2.0.14.');
  // A data é o último dia de exibição, no horário de Brasília (UTC-3).
  const day=String(input.endsOn||'').trim();
  let endsAt=null;
  if(day){
    const end=/^\d{4}-\d{2}-\d{2}$/.test(day)?new Date(`${day}T23:59:59.999-03:00`):new Date(NaN);
    if(Number.isNaN(end.getTime()))throw fail('Data final inválida.');
    if(end<=now)throw fail('A data final já passou.');
    endsAt=end.toISOString();
  }
  if(kind==='OFFER'&&!endsAt)throw fail('Oferta precisa de data final.');
  return {
    kind,products,minVersion:minVersion||null,endsAt,
    title:text(input.title,{label:'Título',min:3,max:60}),
    body:text(input.body,{label:'Mensagem',min:3,max:280}),
    whatsappText:kind==='OFFER'?text(input.whatsappText,{label:'Texto do WhatsApp',max:300})||null:null,
    popup:input.popup===false?0:1
  };
}

const ready=new WeakSet();
async function schema(db){
  if(ready.has(db))return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    whatsapp_text TEXT, products_json TEXT NOT NULL, min_version TEXT,
    popup INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'DRAFT',
    created_at TEXT NOT NULL, published_at TEXT, ends_at TEXT)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS announcement_receipts (
    announcement_id TEXT NOT NULL, receipt_id TEXT NOT NULL, event TEXT NOT NULL,
    product TEXT NOT NULL, app_version TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY(announcement_id,receipt_id,event))`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_announcements_status ON announcements(status,published_at)').run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS announcement_usage (
    day TEXT NOT NULL, product TEXT NOT NULL, version TEXT NOT NULL,
    queries INTEGER NOT NULL DEFAULT 0, computers INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(day,product,version))`).run();
  ready.add(db);
}

function rowProducts(row){try{const value=JSON.parse(row.products_json);return Array.isArray(value)?value:[];}catch{return [];}}
const live=(row,now)=>row.status==='ACTIVE'&&(!row.ends_at||row.ends_at>now);

// Dia no horário de Brasília (UTC-3).
export const usageDay=(now=Date.now(),back=0)=>new Date(now-3*36e5-back*864e5).toISOString().slice(0,10);

// Soma totais por sistema, versão e dia. Não grava IP, loja nem identificador do computador.
async function countUsage(db,product,version,first){
  const day=usageDay(),clean=parseVersion(version).join('.');
  // O teto impede que versões inventadas encham a tabela.
  await db.prepare(`INSERT INTO announcement_usage(day,product,version,queries,computers)
    SELECT ?,?,?,1,? WHERE EXISTS(SELECT 1 FROM announcement_usage WHERE day=? AND product=? AND version=?)
      OR (SELECT COUNT(*) FROM announcement_usage WHERE day=? AND product=?)<?
    ON CONFLICT(day,product,version) DO UPDATE SET queries=queries+1,computers=computers+excluded.computers`)
    .bind(day,product,clean,first?1:0,day,product,clean,day,product,USAGE_VERSIONS_PER_DAY).run();
}

async function adminUsage(db){
  const now=Date.now(),today=usageDay(now),since=usageDay(now,USAGE_DAYS-1),week=usageDay(now,6);
  await db.prepare('DELETE FROM announcement_usage WHERE day<?').bind(usageDay(now,USAGE_KEEP_DAYS)).run();
  const rows=(await db.prepare(`SELECT product,version,MAX(day) AS last_day,
      SUM(CASE WHEN day=? THEN computers ELSE 0 END) AS today,
      MAX(CASE WHEN day>=? THEN computers ELSE 0 END) AS best_day,
      SUM(CASE WHEN day>=? THEN queries ELSE 0 END) AS queries
    FROM announcement_usage WHERE day>=? GROUP BY product,version`).bind(today,week,week,since).all()).results||[];
  const newer=(a,b)=>{const x=parseVersion(a),y=parseVersion(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return y[i]-x[i];return 0;};
  return json({today,versions:rows.filter(row=>Object.hasOwn(ANNOUNCEMENT_PRODUCTS,row.product))
    .map(row=>({product:row.product,version:row.version,today:Number(row.today),bestDay:Number(row.best_day),queries:Number(row.queries),lastDay:row.last_day}))
    .sort((a,b)=>a.product.localeCompare(b.product)||newer(a.version,b.version))});
}

async function publicList(url,db){
  const product=String(url.searchParams.get('product')||'').toUpperCase(),version=url.searchParams.get('version');
  if(!Object.hasOwn(ANNOUNCEMENT_PRODUCTS,product)||!parseVersion(version))return json({error:'Sistema ou versão inválidos.'},400);
  // A contagem nunca pode impedir o cliente de receber os avisos.
  try{await countUsage(db,product,version,url.searchParams.get('first')==='1');}catch(error){console.warn('Contagem de versão indisponível.',error?.message);}
  const now=new Date().toISOString();
  const rows=(await db.prepare("SELECT * FROM announcements WHERE status='ACTIVE' AND (ends_at IS NULL OR ends_at>?) ORDER BY published_at DESC LIMIT 200").bind(now).all()).results||[];
  const announcements=rows.filter(row=>rowProducts(row).includes(product)&&versionAtLeast(version,row.min_version)).slice(0,PUBLIC_LIMIT)
    .map(row=>({id:row.id,kind:row.kind,title:row.title,body:row.body,whatsappText:row.whatsapp_text||null,popup:Boolean(row.popup),publishedAt:row.published_at,endsAt:row.ends_at||null}));
  return json({announcements});
}

async function recordEvent(request,db,id,readBody){
  if(!String(request.headers.get('content-type')||'').startsWith('application/json'))return json({error:'JSON necessário.'},415);
  const body=await readBody(request);
  const event=String(body.event||'').toUpperCase(),product=String(body.product||'').toUpperCase(),version=String(body.version||'');
  if(!EVENTS.includes(event)||!uuidValid(body.receiptId)||!parseVersion(version))return json({error:'Registro inválido.'},400);
  const row=await db.prepare('SELECT * FROM announcements WHERE id=?').bind(id).first();
  if(!row||!live(row,new Date().toISOString())||!rowProducts(row).includes(product))return json({error:'Aviso indisponível.'},404);
  // O teto limita o estrago de alguém tentando inflar a contagem.
  await db.prepare(`INSERT OR IGNORE INTO announcement_receipts(announcement_id,receipt_id,event,product,app_version,created_at)
    SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM announcement_receipts WHERE announcement_id=?)<?`)
    .bind(id,String(body.receiptId).toLowerCase(),event,product,version.slice(0,40),new Date().toISOString(),id,MAX_RECEIPTS).run();
  return json({accepted:true},202);
}

async function adminList(db){
  const rows=(await db.prepare('SELECT * FROM announcements ORDER BY created_at DESC LIMIT 200').all()).results||[];
  const counts=(await db.prepare('SELECT announcement_id,event,COUNT(*) AS total FROM announcement_receipts GROUP BY announcement_id,event').all()).results||[];
  const totals=new Map();
  for(const item of counts){const entry=totals.get(item.announcement_id)||{};entry[item.event]=Number(item.total);totals.set(item.announcement_id,entry);}
  const now=new Date().toISOString();
  return json({announcements:rows.map(row=>{
    const total=totals.get(row.id)||{};
    return {id:row.id,kind:row.kind,title:row.title,body:row.body,whatsappText:row.whatsapp_text||null,products:rowProducts(row),
      minVersion:row.min_version||null,popup:Boolean(row.popup),status:row.status==='ACTIVE'&&!live(row,now)?'ENDED':row.status,
      createdAt:row.created_at,publishedAt:row.published_at||null,endsAt:row.ends_at||null,
      views:total.VIEW||0,dismissed:total.DISMISS||0,interested:total.INTEREST||0};
  })});
}

async function admin(request,url,db,readBody){
  const base='/v1/admin/announcements';
  if(request.method==='GET'&&url.pathname===base)return adminList(db);
  if(request.method==='GET'&&url.pathname===base+'/usage')return adminUsage(db);
  if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Origem inválida.'},403);
  if(request.method==='POST'&&url.pathname===base){
    const item=normalizeAnnouncement(await readBody(request)),id='aviso-'+crypto.randomUUID();
    await db.prepare(`INSERT INTO announcements(id,kind,title,body,whatsapp_text,products_json,min_version,popup,status,created_at,published_at,ends_at)
      VALUES(?,?,?,?,?,?,?,?,'DRAFT',?,NULL,?)`)
      .bind(id,item.kind,item.title,item.body,item.whatsappText,JSON.stringify(item.products),item.minVersion,item.popup,new Date().toISOString(),item.endsAt).run();
    return json({id,status:'DRAFT'},201);
  }
  const id=decodeURIComponent(url.pathname.slice(base.length+1));
  if(!idValid(id))return json({error:'Aviso inválido.'},400);
  if(request.method==='PATCH'){
    const status=String((await readBody(request)).status||'').toUpperCase();
    if(!STATUSES.includes(status)||status==='DRAFT')return json({error:'Situação inválida.'},400);
    const row=await db.prepare('SELECT * FROM announcements WHERE id=?').bind(id).first();
    if(!row)return json({error:'Aviso não encontrado.'},404);
    const now=new Date().toISOString();
    if(status==='ACTIVE'&&row.ends_at&&row.ends_at<=now)return json({error:'A data final deste aviso já passou.'},409);
    await db.prepare('UPDATE announcements SET status=?,published_at=COALESCE(published_at,?) WHERE id=?').bind(status,status==='ACTIVE'?now:null,id).run();
    return json({id,status});
  }
  if(request.method==='DELETE'){
    // Só rascunho pode ser apagado: aviso já publicado mantém o histórico de resultados.
    const removed=await db.prepare("DELETE FROM announcements WHERE id=? AND status='DRAFT'").bind(id).run();
    return changes(removed)===1?json({removed:true,id}):json({error:'Só é possível apagar rascunhos.'},409);
  }
  return json({error:'Método inválido.'},405);
}

export async function handleAnnouncements(request,env,url,{adminAuthorized,readBody}){
  const path=url.pathname,publicBase='/v1/announcements',adminBase='/v1/admin/announcements';
  const page=path==='/admin/avisos',isAdmin=page||path===adminBase||path.startsWith(adminBase+'/');
  const isPublic=path===publicBase||path.startsWith(publicBase+'/');
  if(!isAdmin&&!isPublic)return null;
  if(isAdmin&&!await adminAuthorized())return page?Response.redirect(new URL('/admin',url),303):json({error:'Não autorizado.'},401);
  if(page)return request.method==='GET'?announcementsPage(ANNOUNCEMENT_PRODUCTS):json({error:'Método inválido.'},405);
  const db=env.DB||env.artisys;
  if(!db)return json({error:'Avisos indisponíveis.'},503);
  await schema(db);
  if(isAdmin)return admin(request,url,db,readBody);
  if(request.method==='GET'&&path===publicBase)return publicList(url,db);
  const match=/^\/v1\/announcements\/(aviso-[a-f0-9-]{36})\/events$/.exec(path);
  if(request.method==='POST'&&match)return recordEvent(request,db,match[1],readBody);
  return json({error:'Rota não encontrada.'},404);
}
