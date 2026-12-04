// Financeiro keeps its existing signed local entitlement; only recovery metadata is online.
const keys=['MCowBQYDK2VwAyEABdZQSLCpfdUrPNbGbeoBqo3C3ARc7dLcGkrW9OksmkQ=','MCowBQYDK2VwAyEABzQASNFMzVcOKDon0JtxQq/wID7Ii+NlXBHruSqkNcg='];
const enc=new TextEncoder();
const bytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const randomTicket=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const normalize=value=>String(value||'').trim().toLowerCase();
const emailValid=value=>value.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const idValid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{4,100}$/.test(value);
const challengeValid=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const codeValid=value=>typeof value==='string'&&/^\d{6}$/.test(value);
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const accepted=()=>json({accepted:true},202);
const invalid=()=>json({error:'Código inválido ou expirado.'},400);
const changes=result=>Number(result?.meta?.changes||0);
async function sha(value){return hex(await crypto.subtle.digest('SHA-256',enc.encode(value)));}
async function digest(pepper,id,challenge,code){
 const key=await crypto.subtle.importKey('raw',enc.encode(pepper),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return hex(await crypto.subtle.sign('HMAC',key,enc.encode(JSON.stringify(['financeiro',id,challenge,code]))));
}
function randomCode(){const max=4294000000;let n;do{n=crypto.getRandomValues(new Uint32Array(1))[0];}while(n>=max);return String(n%1000000).padStart(6,'0');}
export async function verifyFinanceProof(proof,now=Date.now(),trustedKeys=keys){
 try{
  if(typeof proof!=='string'||proof.length>8192||!(/^[A-Za-z0-9_-]+$/).test(proof))return null;
  const envelope=JSON.parse(new TextDecoder().decode(bytes(proof)));
  const p=envelope.payload,signature=bytes(envelope.signature);
  if(!p||p.product!=='artisys-financeiro'||!idValid(p.licenseId)||!['PERPETUAL','TERM','TRIAL'].includes(p.type)||!Number.isFinite(Date.parse(p.issuedAt))||Date.parse(p.issuedAt)>now+300000)return null;
  if(p.type==='PERPETUAL'?p.expiresAt!==undefined:(!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=now||Date.parse(p.expiresAt)<=Date.parse(p.issuedAt)))return null;
  for(const raw of trustedKeys){
   const key=await crypto.subtle.importKey('spki',bytes(raw),{name:'Ed25519'},false,['verify']);
   if(await crypto.subtle.verify('Ed25519',key,signature,enc.encode(JSON.stringify(p))))return p;
  }
 }catch{}
 return null;
}
async function schema(db){
 await db.prepare('CREATE TABLE IF NOT EXISTS financeiro_recovery_email(license_id TEXT PRIMARY KEY,email TEXT NOT NULL,updated_at INTEGER NOT NULL)').run();
 await db.prepare('CREATE TABLE IF NOT EXISTS financeiro_recovery_challenge(license_id TEXT PRIMARY KEY,email TEXT NOT NULL,challenge TEXT NOT NULL,code_hash TEXT NOT NULL,ticket_hash TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,relayed INTEGER NOT NULL DEFAULT 0,consumed INTEGER NOT NULL DEFAULT 0)').run();
}
const adminPage=()=>new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Recuperação Financeiro</title><style>body{font:16px system-ui;max-width:520px;margin:48px auto;padding:20px}label,input,button{display:block;width:100%;box-sizing:border-box;margin:12px 0}input,button{padding:10px}</style><a href="/admin">Voltar à Central</a><h1>Vincular e-mail — Financeiro</h1><p>Use o ID da licença mostrado na tela de recuperação. Confirme o endereço com o titular antes de vincular ou alterar.</p><form id="f"><label>ID da licença<input id="id" required maxlength="100"></label><label>E-mail do titular<input id="email" type="email" required maxlength="254"></label><button>Salvar vínculo</button></form><p id="msg" role="status"></p><script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const m=document.getElementById('msg');try{const r=await fetch('/v1/admin/financeiro/recovery-email',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({licenseId:document.getElementById('id').value.trim(),email:document.getElementById('email').value.trim()})});m.textContent=r.ok?'Vínculo salvo.':'Não foi possível salvar o vínculo.';}catch{m.textContent='Falha de conexão.';}};</script></html>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':"frame-ancestors 'none'; default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}});
export async function handleFinanceRecovery(request,env,url,{adminAuthorized,readBody,verifyProof=verifyFinanceProof}){
 const path=url.pathname,base='/v1/financeiro/password-recovery';
 const admin=path==='/admin/financeiro-recovery'||path==='/v1/admin/financeiro/recovery-email';
 if(!admin&&![base+'/request',base+'/confirm',base+'/relay-authorize'].includes(path))return null;
 if(admin){
  if(!await adminAuthorized())return path.startsWith('/admin/')?Response.redirect(new URL('/admin',url),303):json({error:'Não autorizado.'},401);
  if(path==='/admin/financeiro-recovery'&&request.method==='GET')return adminPage();
  if(request.method!=='POST'||path!=='/v1/admin/financeiro/recovery-email')return json({error:'Método inválido.'},405);
  if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Origem inválida.'},403);
  const body=await readBody(request),id=body.licenseId,email=normalize(body.email);
  if(!idValid(id)||!emailValid(email))return json({error:'Dados inválidos.'},400);
  const db=env.DB||env.artisys;await schema(db);
  await db.batch([db.prepare('INSERT INTO financeiro_recovery_email VALUES (?,?,?) ON CONFLICT(license_id) DO UPDATE SET email=excluded.email,updated_at=excluded.updated_at').bind(id,email,Date.now()),db.prepare('UPDATE financeiro_recovery_challenge SET consumed=1 WHERE license_id=?').bind(id)]);
  return json({saved:true});
 }
 if(request.method!=='POST')return json({error:'Método inválido.'},405);
 if(!String(request.headers.get('content-type')||'').startsWith('application/json'))return json({error:'JSON necessário.'},415);
 const body=await readBody(request),db=env.DB||env.artisys,now=Date.now();
 const pepper=String(env.RECOVERY_PEPPER||'').trim();
 if(!db||!pepper)return json({error:'Recuperação indisponível.'},503);
 const email=normalize(body.email),challenge=body.challenge;
 if(!emailValid(email)||!challengeValid(challenge))return invalid();
 await schema(db);
 if(path===base+'/relay-authorize'){
  if(!idValid(body.licenseId)||!challengeValid(body.ticket)||!codeValid(body.code))return json({authorized:false},403);
  const codeHash=await digest(pepper,body.licenseId,challenge,body.code),ticketHash=await sha(body.ticket);
  const result=await db.prepare('UPDATE financeiro_recovery_challenge SET relayed=1 WHERE license_id=? AND email=? AND challenge=? AND code_hash=? AND ticket_hash=? AND expires_at>? AND relayed=0 AND consumed=0').bind(body.licenseId,email,challenge,codeHash,ticketHash,now).run();
  return changes(result)===1?json({authorized:true}):json({authorized:false},403);
 }
 const p=await verifyProof(body.proof,now);
 if(!p)return path.endsWith('/request')?accepted():invalid();
 const id=p.licenseId;
 const binding=await db.prepare('SELECT email FROM financeiro_recovery_email WHERE license_id=?').bind(id).first();
 const allowed=normalize(binding?.email||p.recoveryEmail);
 if(!allowed||allowed!==email)return path.endsWith('/request')?accepted():invalid();
 if(path.endsWith('/request')){
  const code=randomCode(),ticket=randomTicket(),codeHash=await digest(pepper,id,challenge,code),ticketHash=await sha(ticket);
  const saved=await db.prepare('INSERT INTO financeiro_recovery_challenge (license_id,email,challenge,code_hash,ticket_hash,created_at,expires_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(license_id) DO UPDATE SET email=excluded.email,challenge=excluded.challenge,code_hash=excluded.code_hash,ticket_hash=excluded.ticket_hash,created_at=excluded.created_at,expires_at=excluded.expires_at,attempts=0,relayed=0,consumed=0 WHERE financeiro_recovery_challenge.created_at<=?').bind(id,email,challenge,codeHash,ticketHash,now,now+900000,now-120000).run();
  if(changes(saved)!==1)return json({error:'Aguarde dois minutos para solicitar outro código.'},429);
  try{
   const response=await (env.MAIL_RELAY_FETCH||fetch)('https://oficina-mail.artisys.dev/financeiro-recovery',{method:'POST',redirect:'manual',headers:{'content-type':'application/json'},body:JSON.stringify({licenseId:id,email,challenge,code,ticket}),signal:AbortSignal.timeout(10000)});
   if(!response.ok||(await response.json()).accepted!==true)throw Error('delivery');
  }catch{
   await db.prepare('UPDATE financeiro_recovery_challenge SET consumed=1 WHERE license_id=? AND challenge=?').bind(id,challenge).run();
   return json({error:'Envio temporariamente indisponível.'},503);
  }
  return accepted();
 }
 if(!codeValid(body.code))return invalid();
 const hash=await digest(pepper,id,challenge,body.code);
 const result=await db.prepare('UPDATE financeiro_recovery_challenge SET consumed=1 WHERE license_id=? AND email=? AND challenge=? AND code_hash=? AND expires_at>? AND attempts<5 AND relayed=1 AND consumed=0').bind(id,email,challenge,hash,now).run();
 if(changes(result)===1)return json({verified:true});
 await db.prepare('UPDATE financeiro_recovery_challenge SET attempts=attempts+1 WHERE license_id=? AND email=? AND challenge=? AND expires_at>? AND attempts<5 AND consumed=0').bind(id,email,challenge,now).run();
 return invalid();
}
