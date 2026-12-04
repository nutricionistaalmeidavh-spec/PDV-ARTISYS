const PREFIX='/v1/admin/passkeys/';
const enc=new TextEncoder();
const json=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store'}});
const encode=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const decode=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
const idOf=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,1024}$/.test(value)?value:null;
const nowIso=(ms=Date.now())=>new Date(ms).toISOString();
const maxKeys=8, challengeMillis=120000;
export function passkeyConfig(url,env){
  if(!env.ADMIN_TOKEN||String(env.NEXUS_TRIAL_PEPPER||'').length<20)return null;
  try{
    const site=new URL(env.ADMIN_PASSKEY_ORIGIN);
    if(site.protocol!=='https:'||site.origin!==env.ADMIN_PASSKEY_ORIGIN||url.origin!==site.origin)return null;
    return {rpID:site.hostname,origin:site.origin};
  }catch{return null;}
}
async function digest(pepper,fields){
  const k=await crypto.subtle.importKey('raw',enc.encode(pepper),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(JSON.stringify(fields)))));
}
export async function passkeyRoute({request,env,url,adminDigest,passwordMatches,readBody,newSession}){
  if(!url.pathname.startsWith(PREFIX))return null;
  const config=passkeyConfig(url,env);
  if(!config)return json({error:'Chaves de acesso não estão habilitadas neste endereço.'},404);
  const action=url.pathname.slice(PREFIX.length);
  const isPrivate=['list','register-options','register','remove'].includes(action);
  if(!isPrivate&&!['login-options','login'].includes(action))return json({error:'Rota não encontrada.'},404);
  if(action==='list'?request.method!=='GET':request.method!=='POST')return json({error:'Método inválido.'},405);
  if(action!=='list'&&(request.headers.get('origin')!==config.origin||!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')))
    return json({error:'Origem inválida.'},403);
  const sessionDigest=isPrivate?await adminDigest():null;
  if(isPrivate&&!sessionDigest)return json({error:'Sessão administrativa necessária.'},401);
  const db=env.DB||env.artisys;
  const now=nowIso(), pepper=String(env.NEXUS_TRIAL_PEPPER);
  const scope=await digest(pepper,['CENTRAL_ADMIN_PASSKEY_SCOPE_V1',String(env.ADMIN_TOKEN).trim(),config.origin]);
  const sql=(query,...args)=>db.prepare(query).bind(...args);
  const allKeys=()=>sql('SELECT id,label,created_at AS createdAt,last_used_at AS lastUsedAt FROM admin_passkey_credentials WHERE scope=? ORDER BY created_at',scope).all();
  if(action==='list')return json({keys:(await allKeys()).results||[]});
  if(action==='remove'||action==='register-options'||!isPrivate){
    const subject=await digest(pepper,['PASSKEY_RATE_V1',isPrivate?sessionDigest:request.headers.get('cf-connecting-ip')||'unknown']);
    const bucket=Math.floor(Date.now()/60000);
    const budget=await sql('INSERT INTO admin_passkey_rate(subject,bucket,hits) VALUES(?,?,1) ON CONFLICT(subject,bucket) DO UPDATE SET hits=hits+1 WHERE hits<?',subject,bucket,20).run();
    if(budget.meta?.changes!==1)return json({error:'Muitas tentativas. Aguarde um minuto.'},429);
    if(action.endsWith('-options')){
      await db.batch([sql('DELETE FROM admin_passkey_rate WHERE bucket<?',bucket-10),sql('DELETE FROM admin_passkey_challenges WHERE expires_at<=?',now)]);
    }
  }
  const parsed=await readBody(request);
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return json({error:'Dados inválidos.'},400);
  if(action==='register-options'||action==='remove'){
    if(typeof parsed.password!=='string'||!await passwordMatches(parsed.password))return json({error:'Senha administrativa inválida.'},401);
  }
  if(action==='remove'){
    const id=idOf(parsed.id);
    if(!id)return json({error:'Chave inválida.'},400);
    const rows=await db.batch([
      sql('DELETE FROM admin_sessions WHERE token_digest IN (SELECT session_digest FROM admin_passkey_sessions WHERE credential_id=? AND EXISTS (SELECT 1 FROM admin_passkey_credentials WHERE id=? AND scope=?))',id,id,scope),
      sql('DELETE FROM admin_passkey_credentials WHERE id=? AND scope=?',id,scope)
    ]);
    if(rows[1].meta?.changes!==1)return json({error:'Chave não encontrada.'},404);
    const stillSignedIn=await sql('SELECT token_digest FROM admin_sessions WHERE token_digest=? AND revoked_at IS NULL AND expires_at>?',sessionDigest,nowIso()).first();
    return json({removed:true,signedOut:!stillSignedIn});
  }
  // Existing services and isolated regression tests do not load passkey code unless enabled.
  const {generateRegistrationOptions,verifyRegistrationResponse,generateAuthenticationOptions,verifyAuthenticationResponse}=await import('@simplewebauthn/server');
  if(action.endsWith('-options')){
    const registration=action==='register-options';
    const keys=registration?(await allKeys()).results||[]:[];
    if(keys.length>=maxKeys)return json({error:'Limite de chaves atingido. Remova uma antes de cadastrar outra.'},409);
    const options=registration?await generateRegistrationOptions({
      rpName:'Central de Licenças ArtiSys',rpID:config.rpID,userName:'admin-artisys',userDisplayName:'Administração ArtiSys',
      userID:decode(scope),excludeCredentials:keys.map(key=>({id:key.id})),timeout:60000,attestationType:'none',
      supportedAlgorithmIDs:[-7,-257],authenticatorSelection:{residentKey:'required',userVerification:'required'}
    }):await generateAuthenticationOptions({rpID:config.rpID,userVerification:'required',timeout:60000});
    const id=crypto.randomUUID();
    await sql('INSERT INTO admin_passkey_challenges(id,scope,purpose,challenge,session_digest,expires_at) VALUES(?,?,?,?,?,?)',
      id,scope,registration?'register':'login',options.challenge,sessionDigest||'',nowIso(Date.now()+challengeMillis)).run();
    return json({id,options});
  }
  const challengeId=idOf(parsed.id);
  const credentialId=idOf(parsed.response?.id);
  if(!challengeId||!credentialId||parsed.response.type!=='public-key')return json({error:'Resposta da chave inválida.'},400);
  const challenge=await sql('DELETE FROM admin_passkey_challenges WHERE id=? AND purpose=? AND scope=? AND session_digest=? AND expires_at>? RETURNING challenge',
    challengeId,action,scope,sessionDigest||'',now).first();
  if(!challenge)return json({error:'Solicitação expirada ou já usada. Tente de novo.'},400);
  const binding={expectedChallenge:challenge.challenge,expectedOrigin:config.origin,expectedRPID:config.rpID,requireUserVerification:true};
  if(action==='register'){
    let result;
    try{result=await verifyRegistrationResponse({...binding,response:parsed.response,supportedAlgorithmIDs:[-7,-257]});}
    catch{return json({error:'Não foi possível validar a chave.'},400);}
    if(!result.verified||!result.registrationInfo)return json({error:'Não foi possível validar a chave.'},400);
    const {credential}=result.registrationInfo;
    if(credential.id!==credentialId)return json({error:'Resposta da chave inválida.'},400);
    const label=typeof parsed.label==='string'?parsed.label.trim().slice(0,64):'';
    const stored=await sql('INSERT INTO admin_passkey_credentials(id,scope,public_key,counter,label,created_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM admin_passkey_credentials WHERE scope=?)<? AND EXISTS (SELECT 1 FROM admin_sessions WHERE token_digest=? AND revoked_at IS NULL AND expires_at>?) ON CONFLICT(id) DO NOTHING',
      credential.id,scope,encode(credential.publicKey),credential.counter,label||'Chave de acesso',now,scope,maxKeys,sessionDigest,nowIso()).run();
    return stored.meta?.changes===1?json({registered:true},201):json({error:'A chave já existe ou o limite foi atingido.'},409);
  }
  if(parsed.response.response?.userHandle!==scope)return json({error:'Chave não reconhecida.'},401);
  const key=await sql('SELECT id,public_key,counter FROM admin_passkey_credentials WHERE id=? AND scope=?',credentialId,scope).first();
  if(!key)return json({error:'Chave não reconhecida.'},401);
  let verified;
  try{verified=await verifyAuthenticationResponse({...binding,response:parsed.response,credential:{id:key.id,publicKey:decode(key.public_key),counter:key.counter}});}
  catch{return json({error:'Não foi possível validar a chave de acesso.'},401);}
  if(!verified.verified)return json({error:'Não foi possível validar a chave de acesso.'},401);
  const session=await newSession();
  const writes=await db.batch([
    sql('INSERT INTO admin_sessions(token_digest,created_at,expires_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM admin_passkey_credentials WHERE id=? AND scope=? AND counter=?)',
      session.digest,now,session.expiresAt,key.id,scope,key.counter),
    sql('INSERT INTO admin_passkey_sessions(session_digest,credential_id) SELECT token_digest,? FROM admin_sessions WHERE token_digest=?',key.id,session.digest),
    sql('UPDATE admin_passkey_credentials SET counter=?,last_used_at=? WHERE id=? AND scope=? AND EXISTS (SELECT 1 FROM admin_passkey_sessions WHERE session_digest=?)',
      verified.authenticationInfo.newCounter,now,key.id,scope,session.digest)
  ]);
  return writes[1].meta?.changes===1?session.response:json({error:'Chave removida ou alterada. Tente novamente.'},401);
}
