import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createServer} from 'node:https';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {chromium} from 'playwright';
import {handleRequest,D1AccountStore} from '../cloudflare/account/src/worker.mjs';

const tmp=mkdtempSync(join(tmpdir(),'artisys-passkey-'));
const sqlite=new DatabaseSync(':memory:');
sqlite.exec('PRAGMA foreign_keys=ON');
const make=(query,params=[])=>({
  bind:(...args)=>make(query,args),
  first:async()=>sqlite.prepare(query).get(...params)||null,
  all:async()=>({results:sqlite.prepare(query).all(...params)}),
  run:async()=>({meta:{changes:Number(sqlite.prepare(query).run(...params).changes)}})
});
const db={prepare:make,async batch(queries){
  sqlite.exec('BEGIN');
  try{const out=[];for(const q of queries)out.push(await q.run());sqlite.exec('COMMIT');return out;}
  catch(error){sqlite.exec('ROLLBACK');throw error;}
}};
let browser,server;
try{
  await new D1AccountStore(db).ensureSchema();
  sqlite.exec(readFileSync(new URL('../cloudflare/account/migrations/0007_admin_passkeys.sql',import.meta.url),'utf8'));
  const key=join(tmp,'key.pem'),cert=join(tmp,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost'],{stdio:'ignore'});
  const env={DB:db,ADMIN_TOKEN:'admin-qa-passkey-1',NEXUS_TRIAL_PEPPER:'synthetic-secret-for-isolated-test-only'};
  server=createServer({key:readFileSync(key),cert:readFileSync(cert)},async(req,res)=>{
    const bufs=[];for await(const buf of req)bufs.push(buf);
    const response=await handleRequest(new Request(env.ADMIN_PASSKEY_ORIGIN+req.url,{method:req.method,headers:req.headers,
      body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(bufs)}),env);
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  env.ADMIN_PASSKEY_ORIGIN='https://localhost:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.PASSKEY_E2E_CHROMIUM||undefined,args:['--no-sandbox']});
  const ctx=await browser.newContext({ignoreHTTPSErrors:true});
  const p=await ctx.newPage(), cdp=await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,
    hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  const site=env.ADMIN_PASSKEY_ORIGIN;
  const optionsPath='/v1/admin/passkeys/register-options';
  const makeOptions=(origin)=>handleRequest(new Request(site+optionsPath,{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'}),env);
  assert.equal((await makeOptions('https://outside.example')).status,403);
  assert.equal((await makeOptions(site)).status,401);

  await p.goto(site+'/admin');
  await p.getByLabel('Senha administrativa',{exact:true}).fill(env.ADMIN_TOKEN);
  await p.getByRole('button',{name:'Entrar',exact:true}).click();
  await p.getByRole('heading',{name:'Chaves de acesso da Central'}).waitFor();
  await p.getByLabel('Confirme a senha administrativa').fill('incorreta');
  await p.getByRole('button',{name:'Cadastrar chave'}).click();
  await p.getByText('Senha administrativa inválida.',{exact:true}).waitFor();
  await p.getByLabel('Nome da chave').fill('Dispositivo virtual QA');
  await p.getByLabel('Confirme a senha administrativa').fill(env.ADMIN_TOKEN);
  await p.getByRole('button',{name:'Cadastrar chave'}).click();
  await p.getByText('Chave cadastrada. Você já pode entrar com ela.').waitFor();
  assert.equal((await cdp.send('WebAuthn.getCredentials',{authenticatorId})).credentials.length,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM admin_passkey_credentials').get().n,1);
  await p.getByRole('button',{name:'Sair',exact:true}).click();
  await p.getByRole('heading',{name:'Entrar na Central'}).waitFor();
  const proof=p.waitForRequest(req=>req.url().endsWith('/v1/admin/passkeys/login')&&req.method()==='POST');
  await p.getByRole('button',{name:'Entrar com chave de acesso / Face ID'}).click();
  const sent=(await proof).postData();
  await p.getByRole('heading',{name:'Central de Licenças ArtiSys'}).waitFor();
  const replay=await handleRequest(new Request(site+'/v1/admin/passkeys/login',{method:'POST',
    headers:{origin:site,'content-type':'application/json'},body:sent}),env);
  assert.equal(replay.status,400);
  const keySession=(await ctx.cookies()).find(c=>c.name==='__Host-artisys_admin_session');
  assert.ok(keySession.httpOnly&&keySession.secure&&keySession.sameSite==='Strict');
  await p.getByLabel('Confirme a senha administrativa').fill(env.ADMIN_TOKEN);
  p.once('dialog',dialog=>void dialog.accept());
  const removed=p.waitForResponse(r=>r.url().endsWith('/v1/admin/passkeys/remove')&&r.request().method()==='POST');
  await p.getByRole('button',{name:'Remover',exact:true}).click();
  assert.deepEqual(await (await removed).json(),{removed:true,signedOut:true});
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM admin_passkey_credentials').get().n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM admin_passkey_sessions').get().n,0);
  await p.getByRole('heading',{name:'Entrar na Central'}).waitFor();
  await p.getByLabel('Senha administrativa',{exact:true}).fill(env.ADMIN_TOKEN);
  await p.getByRole('button',{name:'Entrar',exact:true}).click();
  await p.getByRole('heading',{name:'Chaves de acesso da Central'}).waitFor();
  console.log('PASS: HTTPS, rejeição de origem, cadastro protegido, login WebAuthn real, replay bloqueado, revogação e senha de reserva.');
}finally{
  if(browser)await browser.close();
  if(server)server.closeAllConnections?.(),await new Promise(resolve=>server.close(resolve));
  sqlite.close();rmSync(tmp,{force:true,recursive:true});
}
