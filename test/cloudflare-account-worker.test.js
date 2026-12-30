'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

test('NutriWay central, relay, download e ativação por e-mail',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),messages=[];
 const mailer=(await import('../cloudflare/oficina-password-mailer/worker.mjs')).default;
 const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie);
 const email='qa@example.invalid',product='NUTRIWAY';
 const issue=()=>handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email,product})}),e);
 e.NUTRIWAY_RELEASE_FETCH=async()=>new Response('',{status:404});
 assert.equal((await issue()).status,503);
 e.NUTRIWAY_RELEASE_TAG='v1.0.0';
 const name='NutriWay-1.0.0-windows-x64-setup.exe',asset='https://github.com/nutricionistaalmeidavh-spec/NutriWay/releases/download/v1.0.0/'+name;
 e.NUTRIWAY_RELEASE_FETCH=async()=>Response.json({tag_name:'v1.0.0',assets:[{name,size:42,state:'uploaded',browser_download_url:asset}]});
 e.MAIL_RELAY_FETCH=async(url,options)=>{
 const old=globalThis.fetch;
 try{
 globalThis.fetch=async(u,o)=>handleRequest(new Request(u,o),e);
 return await mailer.fetch(new Request(url,options),{EMAIL:{send:async m=>messages.push(m)}});
 }finally{globalThis.fetch=old}
 };
 const r=await issue(),data=await r.json();
 assert.equal(r.status,201);
 assert.equal(data.delivery.status,'sent');
 assert.equal(messages[0].to,email);
 assert.ok(messages[0].text.includes(data.code));
 const ticket=messages[0].text.match(/Código de download: (\S+)/)[1];
 const download=mail=>handleRequest(new Request('https://pdv-artisys.sistema-artisys.workers.dev/download/nutriway',{method:'POST',body:new URLSearchParams({email:mail,ticket})}),e);
 assert.equal((await download('outro@example.invalid')).status,403);
 assert.equal((await download(email)).headers.get('location'),asset);
 const activate=mail=>handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({product,email:mail,code:data.code,installationId:'nutriway-qa-0001'})}),e);
 assert.equal((await activate('outro@example.invalid')).status,400);
 assert.equal((await activate(email)).status,200);
 assert.equal((await activate(email)).status,400);
});
class MemoryStore {
  constructor(){this.accounts=new Map();this.licenses=[];this.tokens=[];this.recoveryTokens=[];this.installations=new Map();this.adminSessions=[];}
  async findAccount(email){return this.accounts.get(email)||null;}
  async findActiveLicense(email,product='PDV'){return [...this.licenses].reverse().find(x=>x.email===email&&(x.product||'PDV')===product&&x.status==='ACTIVE'&&(!x.expiresAt||x.expiresAt>new Date().toISOString()))||null;}
  async saveActivationToken(token){this.tokens.push({...token});}
  async authorizeWelcomeRelay({tokenId,at}){const x=this.tokens.find(t=>t.id===tokenId);if(!x||x.welcomedAt||x.usedAt||x.expiresAt<=at)return false;x.welcomedAt=at;return true;}
  async findActivationToken({email,digest,now,product='PDV'}){return [...this.tokens].reverse().find(x=>x.email===email&&(x.product||'PDV')===product&&x.tokenDigest===digest&&!x.usedAt&&x.expiresAt>now)||null;}
  async consumeActivationToken(id,usedAt){const x=this.tokens.find(t=>t.id===id);if(!x||x.usedAt||x.expiresAt<=usedAt)return false;x.usedAt=usedAt;return true;}
  async saveInstallation(record){this.installations.set(record.installationId,{...record});}
  async findInstallation(id){const row=this.installations.get(id);if(!row)return null;const license=this.licenses.find(x=>x.id===row.licenseId);return {...row,status:license?.status||'CANCELLED',expiresAt:license?.expiresAt||null,product:license?.product||'PDV'};}
  async provisionLicense({email,product='PDV',expiresAt,maxDevices=null,codeDigest,codeExpiresAt,createdAt}){
    let account=this.accounts.get(email);if(!account){account={id:'acc-'+(this.accounts.size+1),email};this.accounts.set(email,account);}
    this.licenses.filter(x=>x.email===email&&(x.product||'PDV')===product&&x.status==='ACTIVE').forEach(x=>x.status='CANCELLED');
    const license={id:'lic-'+(this.licenses.length+1),accountId:account.id,email,product,status:'ACTIVE',expiresAt,maxDevices};this.licenses.push(license);
    this.tokens.push({id:'tok-'+(this.tokens.length+1),accountId:account.id,licenseId:license.id,installationId:'PENDING',email,product,tokenDigest:codeDigest,expiresAt:codeExpiresAt,createdAt});
    return {accountId:account.id,licenseId:license.id};
  }

  async countInstallations(licenseId){return [...this.installations.values()].filter(i=>i.licenseId===licenseId).length;}
  async registerCRMInstallation(record,maxDevices){const devices=[...this.installations.values()].filter(i=>i.licenseId===record.licenseId);if(devices.length>=maxDevices&&!devices.some(i=>i.installationId===record.installationId))return false;const prior=this.installations.get(record.installationId);if(prior&&prior.licenseId!==record.licenseId)return false;this.installations.set(record.installationId,{...record});return true;}
  async setCRMDeviceLimit(licenseId,maxDevices){const license=this.licenses.find(x=>x.id===licenseId&&['WPPPROSPECTOR','POSPDV'].includes(x.product));if(!license)return false;if([...this.installations.values()].filter(i=>i.licenseId===licenseId).length>maxDevices)return false;license.maxDevices=maxDevices;return true;}
  async removeInstallation(licenseId,installationId){const prior=this.installations.get(installationId);if(!prior||prior.licenseId!==licenseId)return false;this.installations.delete(installationId);return true;}
  async findLicenseById(id){const x=this.licenses.find(l=>l.id===id);return x?{...x}:null;}
  async rotateActivationTokenForLicense({licenseId,codeDigest,codeExpiresAt,createdAt}){
    const license=this.licenses.find(x=>x.id===licenseId&&x.status==='ACTIVE'&&(!x.expiresAt||x.expiresAt>createdAt));
    if(!license)return null;
    for(const token of this.tokens.filter(x=>x.licenseId===licenseId&&!x.usedAt))token.usedAt=createdAt;
    this.tokens.push({id:'tok-'+(this.tokens.length+1),accountId:license.accountId,licenseId,installationId:'PENDING',email:license.email,product:license.product||'PDV',tokenDigest:codeDigest,expiresAt:codeExpiresAt,createdAt});
    return {accountId:license.accountId,licenseId,email:license.email};
  }
  async listLicenses(){return this.licenses.map(x=>{const deviceIds=[...this.installations.values()].filter(i=>i.licenseId===x.id).map(i=>i.installationId);return {id:x.id,email:x.email,product:x.product||'PDV',status:x.status,expires_at:x.expiresAt,max_devices:x.maxDevices??null,installation_id:deviceIds[0]||null,device_count:deviceIds.length,device_ids:deviceIds};});}
  async setLicenseStatus(id,status){const x=this.licenses.find(l=>l.id===id);if(x)x.status=status;}
  async createAdminSession(record){this.adminSessions.push({...record});}
  async findAdminSession({digest,now}){return this.adminSessions.find(x=>x.tokenDigest===digest&&!x.revokedAt&&x.expiresAt>now)||null;}
  async deleteAdminSession(digest){const x=this.adminSessions.find(x=>x.tokenDigest===digest);if(x)x.revokedAt=new Date().toISOString();}
  async saveRecoveryToken(token){this.recoveryTokens.push({...token});}
  async createRecoveryForInstallation({installationId,email,codeDigest,createdAt,expiresAt}){const i=this.installations.get(installationId);if(!i||i.accountEmail!==email||i.status!=='ACTIVE')return null;const tokenId='rec-'+(this.recoveryTokens.length+1);for(const prior of this.recoveryTokens.filter(x=>x.email===email&&x.installationId===installationId&&!x.usedAt))prior.usedAt=createdAt;this.recoveryTokens.push({id:tokenId,accountId:i.accountId,email,installationId,tokenDigest:codeDigest,attempts:0,createdAt,expiresAt});return {accountId:i.accountId,tokenId};}
  async findRecoveryToken({email,installationId,digest,now}){return [...this.recoveryTokens].reverse().find(x=>x.email===email&&x.installationId===installationId&&x.tokenDigest===digest&&!x.usedAt&&x.expiresAt>now)||null;}
  async consumeRecoveryToken(id,usedAt){const x=this.recoveryTokens.find(t=>t.id===id);if(!x||x.usedAt||x.expiresAt<=usedAt)return false;x.usedAt=usedAt;return true;}
  async authorizeRecoveryRelay({tokenId,at}){const x=this.recoveryTokens.find(t=>t.id===tokenId);if(!x||x.usedAt||x.relayedAt||x.expiresAt<=at)return false;x.relayedAt=at;return true;}
  async findLatestRecoveryToken({email,now}){return [...this.recoveryTokens].reverse().find(t=>t.email===email&&!t.usedAt&&t.expiresAt>now)||null;}
}

async function loadWorker(){return import('../cloudflare/account/src/worker.mjs');}
function request(path,init={}){return new Request('https://account.example'+path,{headers:{'content-type':'application/json',...(init.headers||{})},...init});}
function env(){return {ACCOUNT_STORE:new MemoryStore(),ACTIVATION_PEPPER:'activation-test',RECOVERY_PEPPER:'recovery-test',ADMIN_TOKEN:'admin-test'};}
async function login(handleRequest,e,token='admin-test'){
  const response=await handleRequest(request('/v1/admin/session',{method:'POST',body:JSON.stringify({token})}),e);
  return {response,cookie:String(response.headers.get('set-cookie')||'').split(';')[0]};
}
function cookieHeaders(cookie){return {cookie};}

test('admin area shows only login until a secure session exists',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  assert.equal((await handleRequest(request('/health'),e)).status,200);
  const loginPage=await handleRequest(request('/admin'),e);
  assert.equal(loginPage.status,200);
  const loginHtml=await loginPage.text();
  assert.match(loginHtml,/Entrar na Central/i);
  assert.doesNotMatch(loginHtml,/Liberar novo acesso/i);
  assert.equal((await handleRequest(request('/v1/admin/licenses'),e)).status,401);
});

test('valid ADMIN_TOKEN creates HttpOnly secure same-site session and reveals the Central',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const {response,cookie}=await login(handleRequest,e);
  assert.equal(response.status,204);
  const setCookie=response.headers.get('set-cookie');
  assert.match(setCookie,/__Host-artisys_admin_session=/);
  assert.match(setCookie,/HttpOnly/i);
  assert.match(setCookie,/Secure/i);
  assert.match(setCookie,/SameSite=Strict/i);
  assert.match(setCookie,/Path=\//i);
  assert.doesNotMatch(setCookie,/admin-test/);
  assert.ok(cookie);

  const panel=await handleRequest(request('/admin',{headers:cookieHeaders(cookie)}),e);
  const html=await panel.text();
  assert.match(html,/Central de Licenças ArtiSys/);
  assert.match(html,/Liberar novo acesso/i);
  assert.match(html,/Voc[eê] envia o c[oó]digo ao cliente/i);
  assert.match(html,/Copiar c[oó]digo/i);
  assert.match(html,/Sair/i);
  assert.doesNotMatch(html,/id="token"|Bearer\s*['"+]/i);
});

test('invalid ADMIN_TOKEN cannot create an admin session',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const {response}=await login(handleRequest,e,'wrong-token');
  assert.equal(response.status,401);
  assert.equal(response.headers.get('set-cookie'),null);
});

test('logout revokes the D1-backed session and clears the cookie',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const {cookie}=await login(handleRequest,e);
  assert.equal((await handleRequest(request('/v1/admin/licenses',{headers:cookieHeaders(cookie)}),e)).status,200);
  const logout=await handleRequest(request('/v1/admin/session',{method:'DELETE',headers:cookieHeaders(cookie)}),e);
  assert.equal(logout.status,204);
  assert.match(logout.headers.get('set-cookie'),/Max-Age=0/i);
  assert.equal((await handleRequest(request('/v1/admin/licenses',{headers:cookieHeaders(cookie)}),e)).status,401);
});

test('worker accepts the existing Cloudflare D1 binding named artisys',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../cloudflare/account/src/worker.mjs'),'utf8');
  assert.match(source,/env\.DB\s*\|\|\s*env\.artisys/);
});

test('admin releases license and displays a six digit code that activates exactly one installation',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const {cookie}=await login(handleRequest,e);
  let response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'Owner@Example.com'})}),e);
  assert.equal(response.status,201);const released=await response.json();assert.equal(released.email,'owner@example.com');assert.match(released.code,/^\d{6}$/);
  assert.equal(e.ACCOUNT_STORE.tokens[0].installationId,'PENDING');assert.ok(e.ACCOUNT_STORE.tokens[0].tokenDigest);assert.equal('code' in e.ACCOUNT_STORE.tokens[0],false);

  response=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'install-001',email:'owner@example.com',code:released.code})}),e);
  assert.equal(response.status,200);assert.equal((await response.json()).licenseId,released.licenseId);
  assert.equal((await e.ACCOUNT_STORE.findInstallation('install-001')).accountEmail,'owner@example.com');

  const replay=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'install-002',email:'owner@example.com',code:released.code})}),e);
  assert.equal(replay.status,400);
});

test('activation code lasts 48 hours, then expires without cancelling its license',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const {cookie}=await login(handleRequest,e);
  const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'owner@example.com'})}),e);
  assert.equal(response.status,201);
  const released=await response.json();
  const token=e.ACCOUNT_STORE.tokens[0];
  assert.equal(Date.parse(released.codeExpiresAt)-Date.parse(token.createdAt),48*60*60*1000);
  assert.equal(token.expiresAt,released.codeExpiresAt);
  assert.equal(e.ACCOUNT_STORE.licenses[0].expiresAt,null);

  token.expiresAt=new Date(Date.now()-1000).toISOString();
  const expired=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'install-after-expiry',email:'owner@example.com',code:released.code})}),e);
  assert.equal(expired.status,400);
  assert.match((await expired.json()).error,/expirado/i);
  assert.equal(e.ACCOUNT_STORE.licenses[0].status,'ACTIVE');
});

test('activation request no longer sends email or creates a code',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const response=await handleRequest(request('/v1/activation/request',{method:'POST',body:JSON.stringify({installationId:'install-001',email:'owner@example.com'})}),e);
  assert.equal(response.status,202);assert.equal(e.ACCOUNT_STORE.tokens.length,0);
});

test('recovery code can only be generated for the activated installation and is single-use',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const {cookie}=await login(handleRequest,e);
  let response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'owner@example.com'})}),e);
  const released=await response.json();
  await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'install-001',email:'owner@example.com',code:released.code})}),e);

  response=await handleRequest(request('/v1/admin/recovery',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({installationId:'install-001',email:'owner@example.com'})}),e);
  assert.equal(response.status,201);const recovery=await response.json();assert.match(recovery.code,/^\d{6}$/);
  assert.equal(e.ACCOUNT_STORE.recoveryTokens[0].installationId,'install-001');
  assert.equal(Date.parse(recovery.expiresAt)-Date.parse(e.ACCOUNT_STORE.recoveryTokens[0].createdAt),15*60*1000,'PDV manual recovery keeps short lifetime');

  const wrongInstall=await handleRequest(request('/v1/password-recovery/verify',{method:'POST',body:JSON.stringify({installationId:'install-002',email:'owner@example.com',code:recovery.code})}),e);
  assert.equal(wrongInstall.status,400);
  response=await handleRequest(request('/v1/password-recovery/verify',{method:'POST',body:JSON.stringify({installationId:'install-001',email:'owner@example.com',code:recovery.code})}),e);
  assert.equal(response.status,200);assert.equal((await response.json()).verified,true);
  const replay=await handleRequest(request('/v1/password-recovery/verify',{method:'POST',body:JSON.stringify({installationId:'install-001',email:'owner@example.com',code:recovery.code})}),e);
  assert.equal(replay.status,400);
});

test('D1 schema bootstrap executes each DDL statement individually',async()=>{
  const {D1AccountStore}=await loadWorker();
  const prepared=[];
  const db={
    exec(){throw new Error('multi-statement exec must not be used for schema bootstrap');},
    prepare(sql){
      prepared.push(sql);
      return {
        bind(){return this;},
        async run(){return {success:true};},
        async all(){
          if(sql.includes('activation_tokens'))return {results:[{name:'attempts'}]};
           if(sql.includes('table_info(licenses)'))return {results:[{name:'product'}]};
          if(sql.includes('password_recovery_tokens'))return {results:[{name:'installation_id'}]};
          return {results:[]};
        },
        async first(){return null;}
      };
    }
  };
  await new D1AccountStore(db).ensureSchema();
  assert.ok(prepared.some(sql=>/^CREATE TABLE IF NOT EXISTS accounts/i.test(sql)));
  assert.ok(prepared.some(sql=>/^CREATE INDEX IF NOT EXISTS idx_licenses_account_status/i.test(sql)));
  assert.equal(prepared.filter(sql=>/^CREATE TABLE/i.test(sql)).length,7);
  assert.equal(prepared.filter(sql=>/^CREATE INDEX/i.test(sql)).length,9);
});


test('administrator can reissue a 48-hour activation code after formatting without cancelling the existing license',async()=>{
  const {handleRequest}=await loadWorker();const e=env();const {cookie}=await login(handleRequest,e);
  const headers=cookieHeaders(cookie);
  const firstResponse=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email:'owner@example.com'})}),e);
  assert.equal(firstResponse.status,201);const original=await firstResponse.json();
  const firstActivation=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'old-pc-001',email:original.email,code:original.code})}),e);
  assert.equal(firstActivation.status,200);
  const route='/v1/admin/licenses/'+encodeURIComponent(original.licenseId)+'/activation-code';
  const unauthorized=await handleRequest(request(route,{method:'POST'}),e);
  assert.equal(unauthorized.status,401);
  const reissuedResponse=await handleRequest(request(route,{method:'POST',headers}),e);
  assert.equal(reissuedResponse.status,201);
  const reissued=await reissuedResponse.json();
  assert.match(reissued.code,/^\d{6}$/);
  assert.equal(reissued.licenseId,original.licenseId);
  assert.equal(reissued.email,original.email);
  assert.equal(Date.parse(reissued.codeExpiresAt)-Date.parse(e.ACCOUNT_STORE.tokens.at(-1).createdAt),48*60*60*1000);
  assert.equal(e.ACCOUNT_STORE.licenses.length,1);
  assert.equal(e.ACCOUNT_STORE.licenses[0].status,'ACTIVE');
  assert.equal((await e.ACCOUNT_STORE.findInstallation('old-pc-001')).licenseId,original.licenseId);
  const nextActivation=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'formatted-pc-002',email:original.email,code:reissued.code})}),e);
  assert.equal(nextActivation.status,200);
  assert.equal((await e.ACCOUNT_STORE.findInstallation('formatted-pc-002')).licenseId,original.licenseId);
  const replay=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'third-pc-003',email:original.email,code:reissued.code})}),e);
  assert.equal(replay.status,400);
});

test('reissuing a pending code invalidates the previous code without revoking the license',async()=>{
  const {handleRequest}=await loadWorker();const e=env();const {cookie}=await login(handleRequest,e);
  const headers=cookieHeaders(cookie);
  let r=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email:'owner@example.com'})}),e);
  const initial=await r.json();
  r=await handleRequest(request('/v1/admin/licenses/'+initial.licenseId+'/activation-code',{method:'POST',headers}),e);
  assert.equal(r.status,201);const renewed=await r.json();
  assert.equal(e.ACCOUNT_STORE.tokens[0].usedAt!==undefined,true);
  const old=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'old-code-pc',email:initial.email,code:initial.code})}),e);
  assert.equal(old.status,400);
  const accepted=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({installationId:'new-code-pc',email:initial.email,code:renewed.code})}),e);
  assert.equal(accepted.status,200);
  const duplicateRelease=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email:initial.email})}),e);
  assert.equal(duplicateRelease.status,409);
  assert.equal(e.ACCOUNT_STORE.licenses.length,1);
  assert.equal(e.ACCOUNT_STORE.licenses[0].status,'ACTIVE');
  await e.ACCOUNT_STORE.setLicenseStatus(initial.licenseId,'SUSPENDED');
  const suspended=await handleRequest(request('/v1/admin/licenses/'+initial.licenseId+'/activation-code',{method:'POST',headers}),e);
  assert.equal(suspended.status,409);
});

test('PDV e Oficina coexistem por e-mail sem compartilhar ativação ou cancelamento',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),{cookie}=await login(handleRequest,e);
 const headers=cookieHeaders(cookie),email='cliente@example.com';
 const create=async product=>{
  const r=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email,product})}),e);
  assert.equal(r.status,201);return r.json();
 };
 const pdv=await create('PDV'),oficina=await create('OFICINA');
 assert.equal(e.ACCOUNT_STORE.licenses.length,2);
 assert.equal(e.ACCOUNT_STORE.licenses[0].status,'ACTIVE');
 const cross=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({
  email,installationId:'oficina-pc-123',code:pdv.code,product:'OFICINA'
 })}),e);
 assert.equal(cross.status,400);
 const activated=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({
  email,installationId:'oficina-pc-123',code:oficina.code,product:'OFICINA'
 })}),e);
 assert.equal(activated.status,200);
 assert.equal((await activated.json()).product,'OFICINA');
 const status=await handleRequest(request('/v1/license/status?installationId=oficina-pc-123&product=OFICINA'),e);
 assert.equal((await status.json()).active,true);
 const pdvCross=await handleRequest(request('/v1/license/status?installationId=oficina-pc-123&product=PDV'),e);
 assert.equal((await pdvCross.json()).active,false);
 const revoked=await handleRequest(request('/v1/admin/licenses/'+oficina.licenseId,{method:'PATCH',headers,body:JSON.stringify({status:'SUSPENDED'})}),e);
 assert.equal(revoked.status,200);
 assert.equal((await (await handleRequest(request('/v1/license/status?installationId=oficina-pc-123&product=OFICINA'),e)).json()).active,false);
 assert.equal(e.ACCOUNT_STORE.licenses[0].status,'ACTIVE');
});


test('CRM is a separate perpetual product in the shared panel with a configurable installation cap',async()=>{
  const {handleRequest}=await loadWorker(),e=env();
  const {cookie}=await login(handleRequest,e);
  const panel=await (await handleRequest(request('/admin',{headers:cookieHeaders(cookie)}),e)).text();
  assert.match(panel,/value="WPPPROSPECTOR"/);
  assert.match(panel,/maxDevices/);
  const release=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'crm@example.com',product:'WPPPROSPECTOR',maxDevices:2})}),e);
  assert.equal(release.status,201);
  const license=await release.json();
  assert.equal(license.expiresAt,null);
  assert.equal(license.maxDevices,2);
  for(const id of ['crm-dev-001','crm-dev-002']){
    const issued=id==='crm-dev-001'?license:await (await handleRequest(request('/v1/admin/licenses/'+license.licenseId+'/activation-code',{method:'POST',headers:cookieHeaders(cookie)}),e)).json();
    const activated=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email:'crm@example.com',product:'WPPPROSPECTOR',installationId:id,code:issued.code})}),e);
    assert.equal(activated.status,200,id);
    assert.equal((await activated.json()).product,'WPPPROSPECTOR');
  }
  const code3=await (await handleRequest(request('/v1/admin/licenses/'+license.licenseId+'/activation-code',{method:'POST',headers:cookieHeaders(cookie)}),e)).json();
  const third=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email:'crm@example.com',product:'WPPPROSPECTOR',installationId:'crm-dev-003',code:code3.code})}),e);
  assert.equal(third.status,409);
  const removed=await handleRequest(request('/v1/admin/licenses/'+license.licenseId+'/installations/crm-dev-001',{method:'DELETE',headers:cookieHeaders(cookie)}),e);
  assert.equal(removed.status,200);
  const retry=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email:'crm@example.com',product:'WPPPROSPECTOR',installationId:'crm-dev-003',code:code3.code})}),e);
  assert.equal(retry.status,200);
  const old=await handleRequest(request('/v1/license/status?product=WPPPROSPECTOR&installationId=crm-dev-001'),e);
  assert.equal((await old.json()).active,false);
  const live=await handleRequest(request('/v1/license/status?product=WPPPROSPECTOR&installationId=crm-dev-003'),e);
  assert.equal((await live.json()).active,true);
});

test('CRM requires a safe device cap while PDV and Oficina keep their current behavior',async()=>{
  const {handleRequest}=await loadWorker(),e=env(),{cookie}=await login(handleRequest,e);
  for(const bad of [0,21,-1,1.5,'x']){
    const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'invalid@example.com',product:'WPPPROSPECTOR',maxDevices:bad})}),e);
    assert.equal(response.status,400,String(bad));
  }
  const legacy=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'pdv@example.com',product:'PDV'})}),e);
  assert.equal(legacy.status,201);
  assert.equal((await legacy.json()).maxDevices,null);
});


test('CRM device limit can change in the shared admin panel but not below active installation count',async()=>{
  const {handleRequest}=await loadWorker(),e=env(),{cookie}=await login(handleRequest,e);
  let r=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'limit@example.com',product:'WPPPROSPECTOR',maxDevices:1})}),e);
  assert.equal(r.status,201);const license=await r.json();
  r=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email:license.email,product:'WPPPROSPECTOR',installationId:'crm-limit-001',code:license.code})}),e);
  assert.equal(r.status,200);
  r=await handleRequest(request('/v1/admin/licenses/'+license.licenseId,{method:'PATCH',headers:cookieHeaders(cookie),body:JSON.stringify({maxDevices:0})}),e);
  assert.equal(r.status,400);
  r=await handleRequest(request('/v1/admin/licenses/'+license.licenseId,{method:'PATCH',headers:cookieHeaders(cookie),body:JSON.stringify({maxDevices:2})}),e);
  assert.equal(r.status,200);
  assert.equal((await r.json()).maxDevices,2);
  const code=await (await handleRequest(request('/v1/admin/licenses/'+license.licenseId+'/activation-code',{method:'POST',headers:cookieHeaders(cookie)}),e)).json();
  r=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email:license.email,product:'WPPPROSPECTOR',installationId:'crm-limit-002',code:code.code})}),e);
  assert.equal(r.status,200);
  r=await handleRequest(request('/v1/admin/licenses/'+license.licenseId,{method:'PATCH',headers:cookieHeaders(cookie),body:JSON.stringify({maxDevices:1})}),e);
  assert.equal(r.status,409);
});


test('Oficina sends signed OTP through cross-account Cloudflare Email relay',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),outbox=[];
 e.MAIL_RELAY_FETCH=async(url,options)=>{
   assert.equal(url,'https://oficina-mail.artisys.dev/send');
   assert.equal(options.redirect,'manual','Cloudflare Workers runtime rejects redirect:error');
   const payload=JSON.parse(options.body);outbox.push(payload);
   const validation=await handleRequest(request('/v1/password-recovery/relay-authorize',{
     method:'POST',body:options.body
   }),e);
   assert.equal(validation.status,200);
   assert.equal((await validation.json()).authorized,true);
   return {ok:true,json:async()=>({accepted:true})};
 };
 const {cookie}=await login(handleRequest,e);
 const provision=await handleRequest(request('/v1/admin/licenses',{
   method:'POST',headers:cookieHeaders(cookie),
   body:JSON.stringify({email:'owner@example.com',product:'OFICINA'})
 }),e);
 const license=await provision.json(),installationId='oficina-pc-relay';
 const activated=await handleRequest(request('/v1/activation/verify',{
  method:'POST',body:JSON.stringify({email:license.email,installationId,code:license.code,product:'OFICINA'})
 }),e);
 assert.equal(activated.status,200);
 const req=()=>handleRequest(request('/v1/password-recovery/request',{
   method:'POST',body:JSON.stringify({email:license.email,installationId})
 }),e);
 const first=await req();
 assert.equal(first.status,202);
 assert.equal((await first.json()).code,undefined);
 assert.equal(outbox.length,1);
 assert.equal(outbox[0].email,license.email);
 assert.match(outbox[0].signature,/^[a-f0-9]{64}$/);
 const otp=e.ACCOUNT_STORE.recoveryTokens.at(-1);
 assert.equal(Date.parse(otp.expiresAt)-Date.parse(otp.createdAt),48*60*60*1000,'Oficina code must remain valid for exactly 48h');
 const forged=await handleRequest(request('/v1/password-recovery/relay-authorize',{
   method:'POST',body:JSON.stringify({...outbox[0],email:'attacker@example.com'})
 }),e);
 assert.equal(forged.status,403);
 const replay=await handleRequest(request('/v1/password-recovery/relay-authorize',{
   method:'POST',body:JSON.stringify(outbox[0])
 }),e);
 assert.equal(replay.status,403,'delivery ticket can only authorize once');
 assert.equal((await req()).status,202);
 assert.equal(outbox.length,1,'resend cooldown is enforced');
 const verified=await handleRequest(request('/v1/password-recovery/verify',{
  method:'POST',body:JSON.stringify({email:license.email,installationId,code:outbox[0].code})
 }),e);
 assert.equal(verified.status,200);
 assert.equal((await handleRequest(request('/v1/password-recovery/verify',{
  method:'POST',body:JSON.stringify({email:license.email,installationId,code:outbox[0].code})
 }),e)).status,400);
});
test('PDV still supports administrator-assisted recovery without mail relay',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),{cookie}=await login(handleRequest,e);
 const grant=await (await handleRequest(request('/v1/admin/licenses',{
  method:'POST',headers:cookieHeaders(cookie),
  body:JSON.stringify({email:'owner@example.com',product:'PDV'})
 }),e)).json();
 const installationId='pdv-no-relay-001';
 assert.equal((await handleRequest(request('/v1/activation/verify',{
  method:'POST',body:JSON.stringify({email:grant.email,product:'PDV',installationId,code:grant.code})
 }),e)).status,200);
 const requestResult=await handleRequest(request('/v1/password-recovery/request',{
   method:'POST',body:JSON.stringify({email:grant.email,installationId})
 }),e);
 assert.equal(requestResult.status,202);
 assert.equal(e.ACCOUNT_STORE.recoveryTokens.length,0);
});

test('new password recovery code revokes older unused 48h code for same installation',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),sent=[];
 e.MAIL_RELAY_FETCH=async(_url,options)=>{
  const payload=JSON.parse(options.body);sent.push(payload);
  const check=await handleRequest(request('/v1/password-recovery/relay-authorize',{method:'POST',body:options.body}),e);
  assert.equal(check.status,200);
  return {ok:true,json:async()=>({accepted:true})};
 };
 const {cookie}=await login(handleRequest,e);
 const response=await handleRequest(request('/v1/admin/licenses',{
  method:'POST',headers:cookieHeaders(cookie),
  body:JSON.stringify({email:'owner@example.com',product:'OFICINA'})
 }),e);
 const grant=await response.json(),installationId='oficina-pc-reissue';
 assert.equal((await handleRequest(request('/v1/activation/verify',{
  method:'POST',body:JSON.stringify({email:grant.email,installationId,code:grant.code,product:'OFICINA'})
 }),e)).status,200);
 const ask=()=>handleRequest(request('/v1/password-recovery/request',{
  method:'POST',body:JSON.stringify({email:grant.email,installationId})
 }),e);
 assert.equal((await ask()).status,202);
 const prior=e.ACCOUNT_STORE.recoveryTokens.at(-1),firstCode=sent.at(-1).code;
 assert.equal(Date.parse(prior.expiresAt)-Date.parse(prior.createdAt),48*60*60*1000);
 // Advance only the cooldown timestamp so a second code can be issued, not its validity.
 prior.createdAt=new Date(Date.now()-61000).toISOString();
 assert.equal((await ask()).status,202);
 assert.equal(sent.length,2);
 assert.ok(prior.usedAt,'first code must be revoked after second issuance');
 const verify=code=>handleRequest(request('/v1/password-recovery/verify',{
  method:'POST',body:JSON.stringify({email:grant.email,installationId,code})
 }),e);
 assert.equal((await verify(firstCode)).status,400);
 assert.equal((await verify(sent[1].code)).status,200);
});

test('Loja Roupas uses the same licensing center without altering PDV or Oficina',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),deliveries=[];
 e.MAIL_RELAY_FETCH=async(url,options)=>{
  assert.equal(url,'https://oficina-mail.artisys.dev/welcome');
  const payload=JSON.parse(options.body);
  deliveries.push(payload);
  const authorized=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:options.body}),e);
  assert.equal(authorized.status,200);
  assert.equal((await authorized.json()).authorized,true);
  return {ok:true,json:async()=>({accepted:true})};
 };
 const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie);
 const grant=async product=>{
  const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,
   body:JSON.stringify({email:'cliente@example.com',product})}),e);
  assert.equal(response.status,201);return response.json();
 };
 const pdv=await grant('PDV');
 const oficina=await grant('OFICINA');
 const loja=await grant('LOJA_ROUPAS');
 assert.equal(loja.product,'LOJA_ROUPAS');
 assert.equal(loja.delivery.status,'sent');
 assert.equal(deliveries.length,1);
 assert.equal(deliveries[0].code,loja.code);
 assert.equal(e.ACCOUNT_STORE.licenses.length,3);
 assert.equal(e.ACCOUNT_STORE.licenses.filter(x=>x.status==='ACTIVE').length,3);
 assert.equal((await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({
 email:loja.email,product:'PDV',installationId:'loja-pc-01',code:loja.code})}),e)).status,400);
 const activated=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({
 email:loja.email,product:'LOJA_ROUPAS',installationId:'loja-pc-01',code:loja.code})}),e);
 assert.equal(activated.status,200);
 const status=await handleRequest(request('/v1/license/status?installationId=loja-pc-01&product=LOJA_ROUPAS'),e);
 assert.equal((await status.json()).active,true);
 assert.equal((await handleRequest(request('/v1/license/status?installationId=loja-pc-01&product=OFICINA'),e)).status,200);
 const replay=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:JSON.stringify(deliveries[0])}),e);
 assert.equal(replay.status,403,'welcome token is single-use');
 assert.equal(pdv.product,'PDV');assert.equal(oficina.product,'OFICINA');
});
test('email delivery failure is visible without silently claiming license email was sent',async()=>{
 const {handleRequest}=await loadWorker(),e=env();
 e.MAIL_RELAY_FETCH=async()=>({ok:false,status:503,json:async()=>({error:'mail failed'})});
 const {cookie}=await login(handleRequest,e);
 const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),
 body:JSON.stringify({email:'cliente@example.com',product:'LOJA_ROUPAS'})}),e);
 assert.equal(response.status,201);const result=await response.json();
 assert.equal(result.delivery.status,'failed');
 assert.equal(e.ACCOUNT_STORE.licenses.length,1);
 assert.equal(e.ACCOUNT_STORE.licenses[0].status,'ACTIVE');
});


test('Almoxarifado is independently licensed on the existing ArtiSys central',async()=>{
 const {handleRequest}=await loadWorker(),e=env();
 const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie);
 const issue=async product=>{
  const resp=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,
   body:JSON.stringify({email:'same@example.com',product})}),e);
  assert.equal(resp.status,201);return resp.json();
 };
 const oficina=await issue('OFICINA');
 const almox=await issue('ALMOXARIFADO');
 assert.match(almox.code,/^\d{6}$/);
 assert.equal(e.ACCOUNT_STORE.licenses.length,2);
 assert.notEqual(oficina.licenseId,almox.licenseId);
 const invalid=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({
  email:almox.email,code:almox.code,product:'OFICINA',installationId:'almox-pc-1234'
 })}),e);
 assert.equal(invalid.status,400);
 const verified=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({
  email:almox.email,code:almox.code,product:'ALMOXARIFADO',installationId:'almox-pc-1234'
 })}),e);
 assert.equal(verified.status,200);
 assert.equal((await verified.json()).product,'ALMOXARIFADO');
 const status=await handleRequest(request('/v1/license/status?product=ALMOXARIFADO&installationId=almox-pc-1234'),e);
 assert.deepEqual(await status.json(),{active:true,product:'ALMOXARIFADO',expiresAt:null});
 const wrong=await handleRequest(request('/v1/license/status?product=OFICINA&installationId=almox-pc-1234'),e);
 assert.equal((await wrong.json()).active,false);
 const panel=await handleRequest(request('/admin',{headers}),e);
 assert.match(await panel.text(),/value="ALMOXARIFADO"/);
});


test('Almoxarifado issues a signed transactional welcome with activation code without affecting other products',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),deliveries=[];
 e.MAIL_RELAY_FETCH=async(url,options)=>{
  assert.equal(url,'https://oficina-mail.artisys.dev/welcome-almoxarifado');
  const payload=JSON.parse(options.body);deliveries.push(payload);
  const accepted=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:options.body}),e);
  assert.equal(accepted.status,200);
  assert.deepEqual(await accepted.json(),{authorized:true,product:'ALMOXARIFADO'});
  return {ok:true,json:async()=>({accepted:true})};
 };
 const {cookie}=await login(handleRequest,e);
 const headers=cookieHeaders(cookie);
 const issue=async product=>{
  const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email:'almox-client@example.com',product})}),e);
  assert.equal(response.status,201);
  return response.json();
 };
 const old=await issue('OFICINA');
 assert.equal(old.delivery,undefined);
 const almox=await issue('ALMOXARIFADO');
 assert.equal(almox.product,'ALMOXARIFADO');
 assert.equal(almox.delivery.status,'sent');
 assert.equal(deliveries.length,1);
 assert.equal(deliveries[0].code,almox.code);
 assert.equal(deliveries[0].product,'ALMOXARIFADO');
 const replay=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:JSON.stringify(deliveries[0])}),e);
 assert.equal(replay.status,403);
 assert.equal(e.ACCOUNT_STORE.licenses.length,2);
 const reissue=await handleRequest(request('/v1/admin/licenses/'+encodeURIComponent(almox.licenseId)+'/activation-code',{
  method:'POST',headers,body:'{}'
 }),e);
 assert.equal(reissue.status,201);
 assert.equal((await reissue.json()).delivery.status,'sent');
 assert.equal(deliveries.length,2);
 assert.equal((await handleRequest(request('/v1/admin/licenses',{headers}),e)).status,200);
});

test('Almoxarifado welcome cannot re-label signed product or send code for Oficina',async()=>{
 const {handleRequest}=await loadWorker(),e=env();
 let captured;
 e.MAIL_RELAY_FETCH=async(_url,options)=>{captured=JSON.parse(options.body);return {ok:true,json:async()=>({accepted:true})};};
 const {cookie}=await login(handleRequest,e);
 const issued=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),
  body:JSON.stringify({email:'user@example.com',product:'ALMOXARIFADO'})}),e);
 assert.equal(issued.status,201);
 captured.product='LOJA_ROUPAS';
 assert.equal((await handleRequest(request('/v1/license-welcome/relay-authorize',{
  method:'POST',body:JSON.stringify(captured)
 }),e)).status,403);
});

test('public release asset links only redirect to confirmed official commercial EXE and PDF',async()=>{
 const {handleRequest}=await loadWorker();
 const api='https://api.github.com/repos/nutricionistaalmeidavh-spec/Almoxarifado/releases/latest';
 const prefix='https://github.com/nutricionistaalmeidavh-spec/Almoxarifado/releases/download/v1.0.2/';
 const release={
  tag_name:'v1.0.2',draft:false,prerelease:false,
  assets:[
   {name:'ArtiSys-Almoxarifado-Setup-1.0.2.exe',browser_download_url:prefix+'ArtiSys-Almoxarifado-Setup-1.0.2.exe'},
   {name:'ArtiSys-Almoxarifado-Setup-1.0.2-Commercial.exe',browser_download_url:prefix+'ArtiSys-Almoxarifado-Setup-1.0.2-Commercial.exe'},
   {name:'Manual-ArtiSys-Almoxarifado.pdf',browser_download_url:prefix+'Manual-ArtiSys-Almoxarifado.pdf'}
  ]
 };
 const env={ALMOX_RELEASE_FETCH:async(url)=>{assert.equal(url,api);return Response.json(release);}};
 for(const [path,asset] of [
  ['/download/almoxarifado','ArtiSys-Almoxarifado-Setup-1.0.2-Commercial.exe'],
  ['/manual/almoxarifado.pdf','Manual-ArtiSys-Almoxarifado.pdf']
 ]){
  const response=await handleRequest(request(path),env);
  assert.equal(response.status,302);
  assert.equal(response.headers.get('location'),prefix+asset);
 }
 const missing={...release,assets:release.assets.filter(x=>!x.name.includes('Commercial'))};
 const rejected=await handleRequest(request('/download/almoxarifado'),{
  ALMOX_RELEASE_FETCH:async()=>Response.json(missing)
 });
 assert.equal(rejected.status,503,'never redirect client to the unlicensed installer');
});

test('Loja Roupas download e manual apontam só para a release comercial mais nova',async()=>{
 const {handleRequest}=await loadWorker();
 const base='https://github.com/nutricionistaalmeidavh-spec/loja-roupas/releases/download/';
 const mk=(tag,names,extra={})=>({tag_name:tag,draft:false,prerelease:false,...extra,
  assets:names.map(name=>({name,browser_download_url:base+tag+'/'+name}))});
 const all=['Loja-de-Roupas-Comercial-Setup-x64.exe','SHA256SUMS','Manual-Loja-de-Roupas.pdf'];
 const releases=[
  mk('loja-fisica-v0.2.9',['Loja-de-Roupas-Fisica-Setup-x64.exe','SHA256SUMS'],{prerelease:true}),
  mk('v0.2.2',['Loja-de-Roupas-Setup-x64.exe','SHA256SUMS']),
  mk('loja-comercial-v1.0.0',all),
  mk('loja-comercial-v1.2.0',all,{draft:true}),
  mk('loja-comercial-v1.0.10',all)
 ];
 const api='https://api.github.com/repos/nutricionistaalmeidavh-spec/loja-roupas/releases?per_page=40';
 const e={LOJA_RELEASE_FETCH:async url=>{assert.equal(url,api);return Response.json(releases);}};
 for(const [path,name] of [['/download/loja-roupas','Loja-de-Roupas-Comercial-Setup-x64.exe'],['/manual/loja-roupas.pdf','Manual-Loja-de-Roupas.pdf']]){
  const response=await handleRequest(request(path),e);
  assert.equal(response.status,302);
  assert.equal(response.headers.get('location'),base+'loja-comercial-v1.0.10/'+name);
 }
 const onlyFree=await handleRequest(request('/download/loja-roupas'),{LOJA_RELEASE_FETCH:async()=>Response.json(releases.slice(0,2))});
 assert.equal(onlyFree.status,503,'nunca redireciona para o instalador livre');
 const noManual=await handleRequest(request('/manual/loja-roupas.pdf'),{LOJA_RELEASE_FETCH:async()=>Response.json([mk('loja-comercial-v1.0.0',all.slice(0,2))])});
 assert.equal(noManual.status,503);
});

test('PetShop: cadastro envia boas-vindas assinadas e ativação devolve direito offline separado',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),deliveries=[];
 const {privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 e.NEXUS_LICENSE_SIGNING_JWK=await crypto.subtle.exportKey('jwk',privateKey);
 const base='https://github.com/nutricionistaalmeidavh-spec/PetShop/releases/download/petshop-comercial-v0.1.0/';
 e.PETSHOP_RELEASE_FETCH=async()=>Response.json([{tag_name:'petshop-comercial-v0.1.0',draft:false,prerelease:false,assets:['PetShop-ArtiSys-Comercial-Setup-x64.exe','Manual-PetShop-ArtiSys.pdf'].map(name=>({name,browser_download_url:base+name}))}]);
 e.MAIL_RELAY_FETCH=async(url,options)=>{
  assert.equal(url,'https://oficina-mail.artisys.dev/welcome-petshop');
  deliveries.push(JSON.parse(options.body));
  const verdict=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:options.body}),e);
  assert.equal(verdict.status,200);assert.deepEqual(await verdict.json(),{authorized:true,product:'PETSHOP'});
  return Response.json({accepted:true});
 };
 const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie);
 const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email:'petshop@example.com',product:'PETSHOP'})}),e);
 assert.equal(response.status,201);
 const grant=await response.json();assert.equal(grant.delivery.status,'sent');assert.equal(deliveries.length,1);
 assert.equal(deliveries[0].code,grant.code);assert.equal(deliveries[0].product,'PETSHOP');
 const duplicate=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email:grant.email,product:'PETSHOP'})}),e);assert.equal(duplicate.status,409);
 const pub=await (await handleRequest(request('/v1/petshop/public-key'),e)).json();assert.equal(pub.kty,'EC');assert.equal(pub.d,undefined);
 const activation=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email:grant.email,product:'PETSHOP',installationId:'petshop-pc-001',code:grant.code})}),e);
 assert.equal(activation.status,200);const {entitlement}=await activation.json();
 assert.equal(entitlement.payload.product,'PETSHOP');assert.equal(entitlement.payload.installationId,'petshop-pc-001');
 const key=await crypto.subtle.importKey('jwk',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(entitlement.signature,'base64url'),new TextEncoder().encode(JSON.stringify(entitlement.payload))),true);
 assert.equal((await handleRequest(request('/download/petshop'),e)).headers.get('location'),base+'PetShop-ArtiSys-Comercial-Setup-x64.exe');
 assert.equal((await handleRequest(request('/manual/petshop.pdf'),e)).headers.get('location'),base+'Manual-PetShop-ArtiSys.pdf');
 const replay=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:JSON.stringify(deliveries[0])}),e);assert.equal(replay.status,403);
 const next=await handleRequest(request('/v1/admin/licenses/'+grant.licenseId+'/activation-code',{method:'POST',headers}),e);assert.equal(next.status,201);assert.equal((await next.json()).delivery.status,'sent');
 assert.equal(e.ACCOUNT_STORE.licenses.length,1);
});
test('PetShop: não libera comprador antes de publicar instalador e PDF comerciais',async()=>{
 const {handleRequest}=await loadWorker(),e=env();
 e.PETSHOP_RELEASE_FETCH=async()=>Response.json([]);
 const {cookie}=await login(handleRequest,e);
 const response=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email:'petshop@example.com',product:'PETSHOP'})}),e);
 assert.equal(response.status,503);assert.equal(e.ACCOUNT_STORE.licenses.length,0);
});

test('POSPDV has independent signed activation, delivery and single-use email recovery',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  e.NEXUS_LICENSE_SIGNING_JWK=await crypto.subtle.exportKey('jwk',keys.privateKey);
  const installer='https://github.com/nutricionistaalmeidavh-spec/POSPDV/releases/download/v0.2.0/POSPDV-Setup-0.2.0.exe';
  e.POSPDV_RELEASE_FETCH=async()=>Response.json({tag_name:'v0.2.0',draft:false,prerelease:false,assets:[{name:'POSPDV-Setup-0.2.0.exe',browser_download_url:installer}]});
  let welcome,recovery;
  e.MAIL_RELAY_FETCH=async(url,options)=>{
    const payload=JSON.parse(options.body);
    if(url.endsWith('/welcome-pospdv')){
      welcome=payload;
      const check=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:options.body}),e);
      assert.deepEqual(await check.json(),{authorized:true,product:'POSPDV'});
    }else{
      recovery=payload;
      const check=await handleRequest(request('/v1/password-recovery/relay-authorize',{method:'POST',body:options.body}),e);
      assert.deepEqual(await check.json(),{authorized:true,product:'POSPDV'});
    }
    return Response.json({accepted:true},{status:202});
  };
  const {cookie}=await login(handleRequest,e),email='pospdv@example.com',installationId='pospdv-installation-001';
  const issue=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email,product:'POSPDV'})}),e);
  assert.equal(issue.status,201);
  const license=await issue.json();assert.equal(license.delivery.status,'sent');assert.equal(welcome.code,license.code);
  const activate=()=>handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email,installationId,product:'POSPDV',code:license.code})}),e);
  const concurrent=await Promise.all([activate(),activate()]);
  assert.equal(concurrent.filter(x=>x.status===200).length,1);
  assert.equal(concurrent.filter(x=>x.status===400).length,1);
  const result=await concurrent.find(x=>x.status===200).json();assert.equal(result.entitlement.payload.product,'POSPDV');
  const recover=await handleRequest(request('/v1/password-recovery/request',{method:'POST',body:JSON.stringify({email,installationId,product:'POSPDV'})}),e);
  assert.equal(recover.status,202);assert.ok(recovery);
  const verify=()=>handleRequest(request('/v1/password-recovery/verify',{method:'POST',body:JSON.stringify({email,installationId,product:'POSPDV',code:recovery.code})}),e);
  assert.equal((await verify()).status,200);assert.equal((await verify()).status,400);
});

test('POSPDV libera segundo computador só na licença escolhida e mantém 1 como padrão',async()=>{
  const {handleRequest}=await loadWorker(),e=env();
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  e.NEXUS_LICENSE_SIGNING_JWK=await crypto.subtle.exportKey('jwk',keys.privateKey);
  const installer='https://github.com/nutricionistaalmeidavh-spec/POSPDV/releases/download/v0.2.0/POSPDV-Setup-0.2.0.exe';
  e.POSPDV_RELEASE_FETCH=async()=>Response.json({tag_name:'v0.2.0',draft:false,prerelease:false,assets:[{name:'POSPDV-Setup-0.2.0.exe',browser_download_url:installer}]});
  e.MAIL_RELAY_FETCH=async()=>Response.json({accepted:true},{status:202});
  const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie),email='dois@example.com';
  const admin=(path,method,body)=>handleRequest(request('/v1/admin/licenses'+path,{method,headers,...(body?{body:JSON.stringify(body)}:{})}),e);
  const license=await (await admin('','POST',{email,product:'POSPDV'})).json();
  const activate=(installationId,code)=>handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email,installationId,product:'POSPDV',code})}),e);
  const reissue=async()=>(await (await admin('/'+license.licenseId+'/activation-code','POST')).json()).code;
  const active=async id=>(await (await handleRequest(request('/v1/license/status?product=POSPDV&installationId='+id),e)).json()).active;
  assert.equal((await activate('pospdv-pc-0001',license.code)).status,200);
  const second=await reissue();
  assert.equal((await activate('pospdv-pc-0002',second)).status,409);
  assert.equal((await admin('/'+license.licenseId,'PATCH',{maxDevices:2})).status,200);
  assert.equal((await activate('pospdv-pc-0002',second)).status,200,'o código recusado pelo limite continua válido');
  assert.equal(await active('pospdv-pc-0001'),true);
  assert.equal(await active('pospdv-pc-0002'),true);
  assert.equal((await activate('pospdv-pc-0003',await reissue())).status,409);
  assert.equal((await admin('/'+license.licenseId,'PATCH',{maxDevices:1})).status,409);
  const panel=await (await handleRequest(request('/admin',{headers}),e)).text();
  assert.match(panel,/'POSPDV'\]\.includes\(license\.product\)\)\{const limit/);
});
test('POSPDV: segundo computador ocupa vaga da licença do principal e respeita o limite',async()=>{
  const {handleRequest}=await loadWorker(),e=env();
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  e.NEXUS_LICENSE_SIGNING_JWK=await crypto.subtle.exportKey('jwk',keys.privateKey);
  const installer='https://github.com/nutricionistaalmeidavh-spec/POSPDV/releases/download/v0.2.0/POSPDV-Setup-0.2.0.exe';
  e.POSPDV_RELEASE_FETCH=async()=>Response.json({tag_name:'v0.2.0',draft:false,prerelease:false,assets:[{name:'POSPDV-Setup-0.2.0.exe',browser_download_url:installer}]});
  e.MAIL_RELAY_FETCH=async()=>Response.json({accepted:true},{status:202});
  const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie),email='terminal@example.com',main='pospdv-principal-01';
  const license=await (await handleRequest(request('/v1/admin/licenses',{method:'POST',headers,body:JSON.stringify({email,product:'POSPDV'})}),e)).json();
  const seat=body=>handleRequest(request('/v1/pospdv/terminals',{method:'POST',body:JSON.stringify({installationId:main,licenseId:license.licenseId,...body})}),e);
  const terminalId='terminal-11111111-2222-4333-8444-555555555555',other='terminal-99999999-2222-4333-8444-555555555555';
  const active=async id=>(await (await handleRequest(request('/v1/license/status?product=POSPDV&installationId='+id),e)).json()).active;
  assert.equal((await seat({action:'claim',terminalId})).status,403,'principal ainda não ativado');
  assert.equal((await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email,installationId:main,product:'POSPDV',code:license.code})}),e)).status,200);
  assert.deepEqual(await (await seat({action:'check'})).json(),{maxDevices:1,used:1});
  assert.equal((await seat({action:'claim',terminalId})).status,409);
  await handleRequest(request('/v1/admin/licenses/'+license.licenseId,{method:'PATCH',headers,body:JSON.stringify({maxDevices:2})}),e);
  const claimed=await seat({action:'claim',terminalId}),{entitlement}=await claimed.json();
  assert.equal(claimed.status,200);
  assert.equal(entitlement.payload.installationId,terminalId);
  assert.equal(entitlement.payload.licenseId,license.licenseId);
  assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},keys.publicKey,Buffer.from(entitlement.signature,'base64url'),Buffer.from(JSON.stringify(entitlement.payload))),true);
  assert.equal((await seat({action:'claim',terminalId})).status,200,'repetir o mesmo terminal não gasta outra vaga');
  assert.equal((await seat({action:'claim',terminalId:other})).status,409);
  assert.equal((await seat({action:'claim',terminalId:'qualquer-coisa'})).status,400);
  assert.equal((await seat({action:'claim',terminalId:other,licenseId:'lic-de-outro'})).status,403);
  assert.equal((await seat({action:'claim',terminalId:other,installationId:terminalId})).status,403,'terminal não abre vaga para outro');
  assert.equal(await active(terminalId),true);
  assert.deepEqual(await (await seat({action:'release',terminalId})).json(),{released:true});
  assert.equal(await active(terminalId),false);
  assert.equal(await active(main),true);
});
test('POSPDV: resolve official latest release redirect when GitHub API is unavailable',async()=>{
  const {handleRequest}=await loadWorker(),e=env();
  const base='https://github.com/nutricionistaalmeidavh-spec/POSPDV/releases/';
  const installer=base+'download/v0.2.0/POSPDV-Setup-0.2.0.exe';
  e.POSPDV_RELEASE_FETCH=async(url,options)=>{
    if(url.startsWith('https://api.github.com/'))return new Response(null,{status:403});
    if(url===base+'latest')return new Response(null,{status:302,headers:{location:base+'tag/v0.2.0'}});
    if(url===installer&&options.method==='HEAD')return new Response(null,{status:302,headers:{location:'https://release-assets.githubusercontent.com/github-production-release-asset/test'}});
    throw new Error('Unexpected URL '+url);
  };
  const result=await handleRequest(request('/download/pospdv'),e);
  assert.equal(result.status,302);assert.equal(result.headers.get('location'),installer);
  e.POSPDV_RELEASE_FETCH=async(url)=>url.startsWith('https://api.github.com/')?new Response(null,{status:429}):new Response(null,{status:302,headers:{location:'https://example.com/releases/tag/v0.2.0'}});
  assert.equal((await handleRequest(request('/download/pospdv'),e)).status,503);
});

test('MARKETPDV has independent signed activation, delivery and single-use email recovery',async()=>{
  const {handleRequest}=await loadWorker();const e=env();
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  e.NEXUS_LICENSE_SIGNING_JWK=await crypto.subtle.exportKey('jwk',keys.privateKey);
  const installer='https://github.com/nutricionistaalmeidavh-spec/marketpdv/releases/download/v0.2.0/MarketPDV-Setup-0.2.0.exe';
  e.MARKETPDV_RELEASE_FETCH=async()=>Response.json({tag_name:'v0.2.0',draft:false,prerelease:false,assets:[{name:'MarketPDV-Setup-0.2.0.exe',browser_download_url:installer}]});
  let welcome,recovery;
  e.MAIL_RELAY_FETCH=async(url,options)=>{
    const payload=JSON.parse(options.body);
    if(url.endsWith('/welcome-marketpdv')){
      welcome=payload;
      const check=await handleRequest(request('/v1/license-welcome/relay-authorize',{method:'POST',body:options.body}),e);
      assert.deepEqual(await check.json(),{authorized:true,product:'MARKETPDV'});
    }else{
      recovery=payload;
      const check=await handleRequest(request('/v1/password-recovery/relay-authorize',{method:'POST',body:options.body}),e);
      assert.deepEqual(await check.json(),{authorized:true,product:'MARKETPDV'});
    }
    return Response.json({accepted:true},{status:202});
  };
  const {cookie}=await login(handleRequest,e),email='marketpdv@example.com',installationId='marketpdv-installation-001';
  const issue=await handleRequest(request('/v1/admin/licenses',{method:'POST',headers:cookieHeaders(cookie),body:JSON.stringify({email,product:'MARKETPDV'})}),e);
  assert.equal(issue.status,201);
  const license=await issue.json();assert.equal(license.delivery.status,'sent');assert.equal(welcome.code,license.code);
  const activate=()=>handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email,installationId,product:'MARKETPDV',code:license.code})}),e);
  const wrong=await handleRequest(request('/v1/activation/verify',{method:'POST',body:JSON.stringify({email,installationId,product:'POSPDV',code:license.code})}),e);
  assert.equal(wrong.status,400);
  const concurrent=await Promise.all([activate(),activate()]);
  assert.equal(concurrent.filter(x=>x.status===200).length,1);
  assert.equal(concurrent.filter(x=>x.status===400).length,1);
  const result=await concurrent.find(x=>x.status===200).json();assert.equal(result.entitlement.payload.product,'MARKETPDV');
  const download=await handleRequest(request('/download/marketpdv'),e);
  assert.equal(download.status,302);
  assert.equal(download.headers.get('location'),installer);
  const status=await handleRequest(request('/v1/license/status?product=MARKETPDV&installationId='+installationId),e);
  assert.equal((await status.json()).active,true);
  assert.equal(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},keys.publicKey,
    Buffer.from(result.entitlement.signature,'base64url'),Buffer.from(JSON.stringify(result.entitlement.payload))),true);
  const recover=await handleRequest(request('/v1/password-recovery/request',{method:'POST',body:JSON.stringify({email,installationId,product:'MARKETPDV'})}),e);
  assert.equal(recover.status,202);assert.ok(recovery);
  const verify=()=>handleRequest(request('/v1/password-recovery/verify',{method:'POST',body:JSON.stringify({email,installationId,product:'MARKETPDV',code:recovery.code})}),e);
  assert.equal((await verify()).status,200);assert.equal((await verify()).status,400);
});

test('Frota na Central: e-mail, isolamento, uso único, reativação e suspensão',async()=>{
 const {handleRequest}=await loadWorker(),e=env(),messages=[];
 const mailer=(await import('../cloudflare/oficina-password-mailer/worker.mjs')).default;
 const {cookie}=await login(handleRequest,e),headers=cookieHeaders(cookie);
 const email='frota@example.invalid',product='FROTA';
 e.MAIL_RELAY_FETCH=async(url,options)=>{
  assert.equal(new URL(url).pathname,'/welcome-frota');
  const old=globalThis.fetch;
  try{
   globalThis.fetch=async(u,o)=>handleRequest(new Request(u,o),e);
   return await mailer.fetch(new Request(url,options),{EMAIL:{send:async m=>messages.push(m)}});
  }finally{globalThis.fetch=old}
 };
 const panel=await handleRequest(request('/admin',{headers}),e);
 assert.equal((await panel.text()).match(/value="FROTA"/g).length,2);
 const send=(path,body,method='POST')=>handleRequest(request(path,{method,headers,body:JSON.stringify(body)}),e);
 const data=await (await send('/v1/admin/licenses',{email,product})).json();
 assert.equal(data.delivery.status,'sent');
 assert.match(data.code,/^\d{6}$/);
 assert.ok(messages[0].text.includes(data.code));
 const verify=(code,installationId,p=product)=>send('/v1/activation/verify',{email,code,installationId,product:p});
 const status=async()=> (await handleRequest(request('/v1/license/status?product=FROTA&installationId=frota-desktop'),e)).json();
 assert.equal((await verify(data.code,'frota-desktop','ALMOXARIFADO')).status,400);
 const attempts=await Promise.all(['frota-desktop','frota-desktop'].map(id=>verify(data.code,id)));
 assert.deepEqual(attempts.map(r=>r.status).sort(),[200,400]);
 assert.equal((await verify(data.code,'frota-second')).status,400);
 assert.deepEqual(await status(),{active:true,product,expiresAt:null});
 const path='/v1/admin/licenses/'+data.licenseId;
 const rotated=await (await send(path+'/activation-code',{})).json();
 assert.ok(messages[1].text.includes(rotated.code));
 assert.equal((await verify(rotated.code,'frota-second')).status,200);
 assert.equal((await send(path,{status:'SUSPENDED'},'PATCH')).status,200);
 assert.equal((await status()).active,false);
});
