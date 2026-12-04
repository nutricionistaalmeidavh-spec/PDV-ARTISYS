import {signNexusEntitlement} from './nexus-trial.mjs';

const PRODUCT='PDV_PLUS';
const RELAY='https://oficina-mail.artisys.dev/pdv-plus';
const json=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store'}});
const iso=(ms=Date.now())=>new Date(ms).toISOString();
const digest=async(secret,...values)=>{
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(JSON.stringify(values))))].map(b=>b.toString(16).padStart(2,'0')).join('');
};
async function read(req){
  const stream=req.body?.getReader();
  if(!stream)return {};
  const decoder=new TextDecoder();let bytes=0,raw='';
  while(true){
    const {done,value}=await stream.read();if(done)break;
    bytes+=value.byteLength;if(bytes>4096){await stream.cancel();throw new Error('payload');}
    raw+=decoder.decode(value,{stream:true});
  }
  const result=JSON.parse(raw+decoder.decode());
  if(!result||typeof result!=='object'||Array.isArray(result))throw new Error('payload');
  return result;
}
const ticketFields=p=>[p.installationId,p.email,p.code,p.issuedAt];
async function validReceipt(env,receipt,id){
  const payload=receipt?.payload,signature=receipt?.signature;
  if(!payload||payload.product!==PRODUCT||payload.installationId!==id||typeof signature!=='string'||!/^[-\w]{86}$/.test(signature))return false;
  const raw=env.NEXUS_LICENSE_SIGNING_JWK,jwk=typeof raw==='string'?JSON.parse(raw):raw;
  const pub=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y,ext:true},{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const bytes=Uint8Array.from(atob(signature.replace(/-/g,'+').replace(/_/g,'/')+'=='),c=>c.charCodeAt(0));
  return crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pub,bytes,new TextEncoder().encode(JSON.stringify(payload)));
}
const validId=x=>typeof x==='string'&&/^plus-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x);
const validCode=x=>typeof x==='string'&&/^\d{6}$/.test(x);
export async function handlePlusRegistration(req,env,url,readyStore){
  const route=url.pathname;
  if(!route.startsWith('/v1/pdv-plus/'))return null;
  if(route==='/v1/pdv-plus/ready'&&req.method==='GET'){
    if(env.PDV_PLUS_REGISTRATION_ENABLED!=='true'||!env.NEXUS_LICENSE_SIGNING_JWK||String(env.NEXUS_TRIAL_PEPPER||'').length<20)return json({ready:false},503);
    try{
      const db=env.DB||env.artisys;
      await db.prepare('SELECT version FROM plus_seen LIMIT 1').first();
      const relay=await fetch(RELAY,{method:'GET',redirect:'error',signal:AbortSignal.timeout(4000)});
      return relay.ok&&(await relay.json())?.ready===true?json({ready:true}):json({ready:false},503);
    }catch{return json({ready:false},503);}
  }
  if(req.method!=='POST')return json({error:'Método inválido.'},405);
  if(env.PDV_PLUS_REGISTRATION_ENABLED!=='true')return json({error:'Cadastro temporariamente indisponível.'},503);
  const secret=String(env.NEXUS_TRIAL_PEPPER||'');
  if(secret.length<20||!env.NEXUS_LICENSE_SIGNING_JWK)return json({error:'Cadastro temporariamente indisponível.'},503);
  let data;try{data=await read(req)}catch{return json({error:'Dados inválidos.'},400);}
  const installationId=data.installationId, email=typeof data.email==='string'?data.email.trim().toLowerCase():'';
  if(!validId(installationId))return json({error:'Instalação inválida.'},400);
  if(!['/v1/pdv-plus/seen','/v1/pdv-plus/check'].includes(route)&&(!email||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return json({error:'E-mail inválido.'},400);
  const db=env.DB||env.artisys, now=iso(), ip=req.headers.get('cf-connecting-ip');
  const s=(sql,...args)=>db.prepare(sql).bind(...args);
  const rate=async(subject,limit)=>{
    const key=await digest(secret,'plus-rate',subject);
    const r=await s('INSERT INTO plus_rate (subject,bucket,hits) VALUES (?,?,1) ON CONFLICT(subject,bucket) DO UPDATE SET hits=hits+1 WHERE hits<?',key,now.slice(0,13),limit).run();
    return r.meta?.changes===1;
  };
  if(route==='/v1/pdv-plus/check'){
    if(!await validReceipt(env,data.receipt,installationId))return json({error:'Comprovante inválido.'},403);
    const row=await s('SELECT l.id,l.status,l.expires_at FROM installations i JOIN licenses l ON l.id=i.license_id WHERE i.installation_id=? AND l.product=?',installationId,PRODUCT).first();
    return json({active:row?.id===data.receipt.payload.licenseId&&row.status==='ACTIVE'&&(!row.expires_at||row.expires_at>now)});
  }
  if(route==='/v1/pdv-plus/relay-authorize'){
    if(!validCode(data.code)||!Number.isFinite(Date.parse(data.issuedAt))||Math.abs(Date.now()-Date.parse(data.issuedAt))>65000)return json({authorized:false},403);
    // WebCrypto verifies the HMAC before the one-time SQL claim.
    if(typeof data.signature!=='string'||!/^[a-f0-9]{64}$/.test(data.signature))return json({authorized:false},403);
    const enc=new TextEncoder();
    const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('HMAC',key,Uint8Array.from(data.signature.match(/../g),b=>parseInt(b,16)),enc.encode(JSON.stringify(['plus-mail',...ticketFields({...data,email})]))))return json({authorized:false},403);
    const claimed=await s('UPDATE plus_challenges SET mailed=1 WHERE installation_id=? AND email=? AND digest=? AND mailed=0 AND expires_at>?',installationId,email,await digest(secret,'plus-otp',installationId,email,data.code),now).run();
    return json({authorized:claimed.meta?.changes===1});
  }
  if(route==='/v1/pdv-plus/seen'){
    if(ip&&!await rate('seen-ip:'+ip,120))return json({accepted:true},202);
    const version=typeof data.version==='string'&&/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(data.version)?data.version:null;
    await s('INSERT INTO plus_seen(installation_id,version,seen_at) VALUES (?,?,?) ON CONFLICT(installation_id) DO UPDATE SET version=excluded.version,seen_at=excluded.seen_at',installationId,version,now).run();
    return json({accepted:true},202);
  }
  if(route==='/v1/pdv-plus/request'){
    const cutoff=iso(Date.now()-60000);
    if(ip&&!await rate('request-ip:'+ip,20)||!await rate('request-email:'+email,5)||!await rate('request-install:'+installationId,5))return json({error:'Muitas tentativas. Tente novamente mais tarde.'},429);
    // Retenção curta dos dados que não viraram cadastro; sem enviar IP bruto ao banco.
    await db.batch([s('DELETE FROM plus_rate WHERE bucket<?',iso(Date.now()-86400000).slice(0,13)),s('DELETE FROM plus_challenges WHERE expires_at<?',now),s('DELETE FROM plus_seen WHERE seen_at<?',iso(Date.now()-30*86400000))]);
    const bytes=new Uint32Array(1);do{crypto.getRandomValues(bytes)}while(bytes[0]>=4294000000);
    const code=String(bytes[0]%1000000).padStart(6,'0');
    const saved=await s('INSERT INTO plus_challenges(installation_id,email,digest,issued_at,expires_at,attempts,mailed) VALUES(?,?,?,?,?,0,0) ON CONFLICT(installation_id) DO UPDATE SET email=excluded.email,digest=excluded.digest,issued_at=excluded.issued_at,expires_at=excluded.expires_at,attempts=0,mailed=0 WHERE plus_challenges.issued_at<=?',installationId,email,await digest(secret,'plus-otp',installationId,email,code),now,iso(Date.now()+15*60000),cutoff).run();
    if(saved.meta?.changes!==1)return json({error:'Aguarde um minuto para reenviar.'},429);
    const payload={email,installationId,code,issuedAt:now};
    payload.signature=await digest(secret,'plus-mail',...ticketFields(payload));
    try{
      const res=await (env.PDV_PLUS_MAIL_FETCH||fetch)(RELAY,{method:'POST',redirect:'error',body:JSON.stringify(payload),headers:{'content-type':'application/json'},signal:AbortSignal.timeout(10000)});
      if(res.ok&&(await res.json())?.accepted===true)return json({accepted:true},202);
    }catch{}
    await s('DELETE FROM plus_challenges WHERE installation_id=? AND issued_at=?',installationId,now).run();
    return json({error:'Não foi possível enviar o código. Tente novamente.'},503);
  }
  if(route==='/v1/pdv-plus/confirm'){
    if(!validCode(data.code))return json({error:'Código inválido.'},400);
    if(ip&&!await rate('confirm-ip:'+ip,120))return json({error:'Muitas tentativas. Tente mais tarde.'},429);
    const codeHash=await digest(secret,'plus-otp',installationId,email,data.code);
    // Increment only for the current challenge; SQL serializes competing verifications.
    const attempt=await s('UPDATE plus_challenges SET attempts=attempts+1 WHERE installation_id=? AND email=? AND expires_at>? AND mailed=1 AND attempts<5 RETURNING digest,attempts',installationId,email,now).first();
    if(!attempt||attempt.digest!==codeHash)return json({error:'Código inválido ou expirado.'},400);
    await readyStore(env);
    const existing=await s('SELECT l.id,l.status,l.expires_at FROM licenses l JOIN accounts a ON a.id=l.account_id WHERE a.email_normalized=? AND l.product=? ORDER BY l.created_at DESC LIMIT 1',email,PRODUCT).first();
    if(existing&&(existing.status!=='ACTIVE'||existing.expires_at&&existing.expires_at<=now))return json({error:'Acesso suspenso. Fale com o suporte.'},403);
    const licenseId=existing?.id||'license-'+await digest(secret,'plus-license-id',email);
    const receipt=await signNexusEntitlement(env,{licenseId,product:PRODUCT,installationId,issuedAt:now,expiresAt:existing?.expires_at||null});
    const accountId='account-'+crypto.randomUUID();
    const challenge='SELECT 1 FROM plus_challenges WHERE installation_id=? AND email=? AND digest=? AND expires_at>? AND attempts<=5 AND mailed=1';
    const args=[installationId,email,codeHash,now];
    const result=await db.batch([
      s('INSERT INTO accounts(id,email_normalized,created_at) SELECT ?,?,? WHERE EXISTS('+challenge+') ON CONFLICT(email_normalized) DO NOTHING',accountId,email,now,...args),
      s("INSERT INTO licenses(id,account_id,product,status,created_at,metadata_json) SELECT ?,id,?,'ACTIVE',?,'{\"kind\":\"COMMERCIAL\",\"source\":\"AUTO_SIGNUP\"}' FROM accounts WHERE email_normalized=? AND EXISTS("+challenge+') ON CONFLICT(id) DO NOTHING',licenseId,PRODUCT,now,email,...args),
      s("INSERT INTO installations(installation_id,account_id,license_id,activated_at,last_seen_at) SELECT ?,account_id,id,?,? FROM licenses WHERE id=? AND product=? AND status='ACTIVE' AND (expires_at IS NULL OR expires_at>?) AND EXISTS("+challenge+') ON CONFLICT(installation_id) DO UPDATE SET last_seen_at=excluded.last_seen_at WHERE installations.license_id=excluded.license_id',installationId,now,now,licenseId,PRODUCT,now,...args),
      s('DELETE FROM plus_challenges WHERE installation_id=? AND email=? AND digest=? AND expires_at>? AND attempts<=5 AND mailed=1',...args)
    ]);
    if(result[2].meta?.changes!==1)return json({error:'Não foi possível vincular este terminal. Fale com o suporte.'},409);
    return json({receipt},201);
  }
  return json({error:'Rota não encontrada.'},404);
}

export async function listPlusInstallations(env){
  const db=env.DB||env.artisys;
  return (await db.prepare(`
    SELECT p.installation_id AS installationId,p.version,p.seen_at AS lastSeen,
     CASE WHEN l.status='ACTIVE' AND (l.expires_at IS NULL OR l.expires_at>?) THEN 'LIBERADO'
          WHEN l.id IS NOT NULL THEN 'LICENCA_INATIVA'
          ELSE 'AGUARDANDO_VERIFICACAO' END AS status
    FROM plus_seen p LEFT JOIN installations i ON i.installation_id=p.installation_id
    LEFT JOIN licenses l ON l.id=i.license_id AND l.product='PDV_PLUS'
    WHERE p.seen_at>=? ORDER BY p.seen_at DESC LIMIT 200
  `).bind(iso(),iso(Date.now()-30*86400000)).all()).results||[];
}
