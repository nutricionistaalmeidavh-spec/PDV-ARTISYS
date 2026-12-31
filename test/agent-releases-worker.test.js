import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import mailer from '../cloudflare/oficina-password-mailer/worker.mjs';
import {handleRequest} from '../cloudflare/account/src/worker.mjs';

const CENTRAL='https://pdv-artisys.sistema-artisys.workers.dev',EMAIL='cliente@example.com';
const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const publicJwk=await crypto.subtle.exportKey('jwk',keys.publicKey);
function database(){
 const db=new DatabaseSync(':memory:');
 const statement=(sql,args=[])=>({
  bind:(...values)=>statement(sql,values.map(value=>value===undefined?null:value)),
  first:async()=>db.prepare(sql).get(...args)||null,
  all:async()=>({results:db.prepare(sql).all(...args)}),
  run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}})
 });
 return {raw:db,prepare:sql=>statement(sql),batch:list=>Promise.all(list.map(item=>item.run()))};
}
/** Central, serviço de e-mail e GitHub simulados: nada sai da máquina. */
function scenario(t,{mailUp=true}={}){
 const messages=[],state={mailUp},original=globalThis.fetch;
 const env={artisys:database(),ACTIVATION_PEPPER:'pepper-de-teste',ADMIN_TOKEN:'admin-de-teste',AGENT_RELEASE_PUBLIC_JWK:publicJwk,
  AGENT_INSTALLER_FETCH:async url=>{
   const [repo,tag,file]=[['OficinaAgricola','v1.0.16','ArtiSys-Oficina-Setup-1.0.16-Windows-x64-Commercial.exe'],
    ['holerite','v0.5.0','ArtiSys-Holerites-Setup-0.5.0.exe'],['sistema-barbearia','v1.0.0','Nexus-Barber-ArtiSys-Setup-1.0.0.exe'],
    ['CLINICASMEDICAS','clinica-v2.0.0','ArtiSys-Clinica-Setup-2.0.0.exe'],
    ['WppProspector','v0.1.6','ArtiSys-WppProspector-Setup-0.1.6-x64.exe'],['PDV-ARTISYS','v2.0.23','ArtiSys-PDV-2.0.23-x64-Setup.exe']].find(([name])=>url.includes(name));
   return Response.json({tag_name:tag,assets:[{browser_download_url:'https://github.com/nutricionistaalmeidavh-spec/'+repo+'/releases/download/'+tag+'/'+file}]});
  },
  MAIL_RELAY_FETCH:async(url,options)=>state.mailUp
   ?mailer.fetch(new Request(url,options),{EMAIL:{send:async message=>messages.push(message)}})
   :new Response('{}',{status:503})};
 globalThis.fetch=async(url,options)=>handleRequest(new Request(url,options),env);
 t.after(()=>{globalThis.fetch=original});
 const call=async(body,{timestamp=String(Date.now()),tamper=''}={})=>{
  const raw=JSON.stringify(body),signed=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,new TextEncoder().encode(timestamp+'.'+raw));
  const response=await handleRequest(new Request(CENTRAL+'/v1/agent/releases',{method:'POST',headers:{'x-artisys-timestamp':timestamp,'x-artisys-signature':Buffer.from(signed).toString('base64url')},body:raw+tamper}),env);
  return {status:response.status,body:await response.json()};
 };
 const licenses=()=>env.artisys.raw.prepare('SELECT product,status,expires_at,metadata_json FROM licenses').all();
 const activate=(product,code)=>handleRequest(new Request(CENTRAL+'/v1/activation/verify',{method:'POST',body:JSON.stringify({product,email:EMAIL,code,installationId:'pc-principal-01'})}),env);
 const list=async(body={},{timestamp=String(Date.now()),tamper='',path='/v1/agent/licenses'}={})=>{
  const raw=JSON.stringify({action:'licenses.list',...body}),signed=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,new TextEncoder().encode(timestamp+'.'+raw));
  const response=await handleRequest(new Request(CENTRAL+path,{method:'POST',headers:{'x-artisys-timestamp':timestamp,'x-artisys-signature':Buffer.from(signed).toString('base64url')},body:raw+tamper}),env);
  return {status:response.status,body:await response.json()};
 };
 return {env,state,messages,call,licenses,activate,list};
}
const order=(extra={})=>({orderRef:'ml-2000020132924052',product:'PDV',email:EMAIL,lifetime:true,...extra});
const codeIn=message=>message.text.match(/Código de ativação: (\d{6})/)[1];

test('PDV: libera, manda o e-mail com instalador e o código ativa de verdade',async t=>{
 const s=scenario(t),result=await s.call(order());
 assert.equal(result.status,201);
 assert.equal(result.body.delivery.status,'sent');
 assert.equal(s.messages[0].to,EMAIL);
 assert.match(s.messages[0].subject,/PDV ArtiSys/);
 assert.match(s.messages[0].text,/\/download\/pdv/);
 const code=codeIn(s.messages[0]);
 assert.ok(!JSON.stringify(result.body).includes(code),'o código não volta na resposta');
 assert.equal((await s.activate('OFICINA',code)).status,400);
 assert.equal((await s.activate('PDV',code)).status,200);
 assert.match(s.licenses()[0].metadata_json,/mercado-livre-agent/);
});
test('Oficina tem e-mail próprio e os downloads apontam para a última versão',async t=>{
 const s=scenario(t);
 assert.equal((await s.call(order({product:'OFICINA'}))).status,201);
 assert.match(s.messages[0].text,/ArtiSys Oficina[\s\S]*\/download\/oficina/);
 for(const [path,file] of [['pdv','ArtiSys-PDV-2.0.23-x64-Setup.exe'],['oficina','ArtiSys-Oficina-Setup-1.0.16-Windows-x64-Commercial.exe']]){
  const response=await handleRequest(new Request(CENTRAL+'/download/'+path),s.env);
  assert.equal(response.status,302);assert.ok(response.headers.get('location').endsWith('/'+file));
 }
});
test('CRM: e-mail próprio, sem pedir senha de administrador, e licença para até 3 computadores',async t=>{
 const s=scenario(t);
 assert.equal((await s.call(order({product:'WPPPROSPECTOR'}))).status,201);
 const {text,subject}=s.messages[0];
 assert.match(subject,/ArtiSys CRM WhatsApp/);assert.match(text,/\/download\/wppprospector/);assert.match(text,/até 3 computadores/);
 assert.doesNotMatch(text,/usuário administrador/);
 assert.equal((await s.activate('PDV',codeIn(s.messages[0]))).status,400);
 assert.equal((await s.activate('WPPPROSPECTOR',codeIn(s.messages[0]))).status,200);
 assert.equal(s.env.artisys.raw.prepare('SELECT max_devices n FROM licenses').get().n,3);
 const response=await handleRequest(new Request(CENTRAL+'/download/wppprospector'),s.env);
 assert.equal(response.status,302);assert.ok(response.headers.get('location').endsWith('/v0.1.6/ArtiSys-WppProspector-Setup-0.1.6-x64.exe'));
});
for(const [product,path,file,name] of [['HOLERITE','holerite','/v0.5.0/ArtiSys-Holerites-Setup-0.5.0.exe',/Ponto e Holerite/],['BARBEARIA','barbearia','/v1.0.0/Nexus-Barber-ArtiSys-Setup-1.0.0.exe',/Nexus Barber/],['CLINICA','clinica','/clinica-v2.0.0/ArtiSys-Clinica-Setup-2.0.0.exe',/ArtiSys Clínica/]])
test(product+': agente e painel liberam, o e-mail leva o instalador e o código vale uma vez só',async t=>{
 const s=scenario(t);
 assert.equal((await s.call(order({product}))).status,201);
 assert.match(s.messages[0].subject,name);assert.ok(s.messages[0].text.includes('/download/'+path));
 const code=codeIn(s.messages[0]);
 assert.equal((await s.activate('PDV',code)).status,400);
 const both=await Promise.all([s.activate(product,code),s.activate(product,code)]);
 assert.deepEqual(both.map(r=>r.status).sort(),[200,400]);
 const status=await handleRequest(new Request(CENTRAL+'/v1/license/status?installationId=pc-principal-01&product='+product),s.env);
 assert.deepEqual((({active,product})=>({active,product}))(await status.json()),{active:true,product});
 const response=await handleRequest(new Request(CENTRAL+'/download/'+path),s.env);
 assert.equal(response.status,302);assert.ok(response.headers.get('location').endsWith(file));
 const session=await handleRequest(new Request(CENTRAL+'/v1/admin/session',{method:'POST',body:JSON.stringify({token:'admin-de-teste'})}),s.env);
 const panel=await handleRequest(new Request(CENTRAL+'/v1/admin/licenses',{method:'POST',headers:{cookie:session.headers.get('set-cookie').split(';')[0]},body:JSON.stringify({email:'painel@example.com',product})}),s.env);
 assert.equal(panel.status,201);assert.equal((await panel.json()).delivery.status,'sent');
 assert.equal(s.messages[1].to,'painel@example.com');
});
test('CLINICA: o instalador do sistema antigo (1.x) nunca vai para o cliente, nem pelo desvio sem API',async t=>{
 const s=scenario(t),tag='plennus-clinic-v1.0.37',base='https://github.com/nutricionistaalmeidavh-spec/CLINICASMEDICAS/releases/';
 const api=async()=>Response.json({tag_name:tag,assets:[{browser_download_url:base+'download/'+tag+'/Plennus-Clinic-Setup-1.0.37.exe'}]});
 const semApi=async url=>url.includes('api.github.com')?new Response('{}',{status:403}):new Response(null,{status:302,headers:{location:base+'tag/'+tag}});
 for(const sender of [api,semApi]){
  s.env.AGENT_INSTALLER_FETCH=sender;
  assert.equal((await handleRequest(new Request(CENTRAL+'/download/clinica'),s.env)).status,503);
  assert.ok((await s.call(order({product:'CLINICA'}))).status>=400);
 }
 assert.equal(s.messages.length,0);
});
test('NutriWay usa a última versão estável quando nenhuma está fixada',async t=>{
 const s=scenario(t),urls=[];
 s.env.NUTRIWAY_RELEASE_FETCH=async url=>{urls.push(url);const name='NutriWay-0.2.2-windows-x64-setup.exe';return Response.json({tag_name:'v0.2.2',assets:[{name,size:1,state:'uploaded',browser_download_url:'https://github.com/nutricionistaalmeidavh-spec/NutriWay/releases/download/v0.2.2/'+name}]})};
 assert.equal((await s.call(order({product:'NUTRIWAY'}))).status,201);
 assert.ok(urls[0].endsWith('/releases/latest'));assert.match(s.messages[0].text,/Código de download: /);
});
test('a validade segue o anúncio, e pedido sem prazo claro é recusado',async t=>{
 const s=scenario(t),next=new Date(Date.now()+365*864e5).toISOString().slice(0,10);
 const yearly=await s.call(order({lifetime:undefined,expiresOn:next}));
 assert.equal(yearly.body.expiresAt,next+'T23:59:59.999Z');
 for(const bad of [{lifetime:undefined},{lifetime:undefined,expiresOn:'2020-01-01'},{expiresOn:next},{product:'NUTRIDESK'},{email:'sem-arroba'},{orderRef:'x'}])
  assert.equal((await s.call(order({orderRef:'ml-1000001',...bad}))).status,400,JSON.stringify(bad));
 assert.equal(s.licenses().length,1);
});
test('repetir o mesmo pedido não cria outra licença nem outro e-mail',async t=>{
 const s=scenario(t);
 const results=await Promise.all([s.call(order()),s.call(order()),s.call(order())]);
 assert.equal(results.filter(r=>r.status===201).length,1);
 assert.equal((await s.call(order())).body.repeated,true);
 assert.equal((await s.call(order({email:'outro@example.com'}))).status,409);
 assert.equal(s.licenses().length,1);assert.equal(s.messages.length,1);
});
test('e-mail que falhou é reenviado com código novo na mesma licença',async t=>{
 const s=scenario(t,{mailUp:false});
 assert.equal((await s.call(order())).body.delivery.status,'failed');
 s.state.mailUp=true;
 assert.equal((await s.call(order())).body.delivery.status,'sent');
 assert.equal(s.licenses().length,1);
 assert.equal((await s.activate('PDV',codeIn(s.messages[0]))).status,200);
});
test('cliente que já tem licença ativa não perde a atual',async t=>{
 const s=scenario(t);await s.call(order());
 const again=await s.call(order({orderRef:'ml-3000003'}));
 assert.equal(again.status,409);assert.equal(again.body.error,'active_license_exists');
 assert.deepEqual(s.licenses().map(l=>l.status),['ACTIVE']);
});
test('sem chave, com assinatura errada, corpo alterado ou pedido antigo, nada é liberado',async t=>{
 const s=scenario(t);
 assert.equal((await s.call(order(),{tamper:' '})).status,401);
 assert.equal((await s.call(order(),{timestamp:String(Date.now()-6*60*1000)})).status,401);
 const unsigned=await handleRequest(new Request(CENTRAL+'/v1/agent/releases',{method:'POST',body:JSON.stringify(order())}),s.env);
 assert.equal(unsigned.status,401);
 s.env.AGENT_RELEASE_PUBLIC_JWK=undefined;
 s.env.AGENT_RELEASE_PUBLIC_JWK=null; // cai na chave de produção, que não assinou este pedido
 assert.ok([401,503].includes((await s.call(order())).status));
 assert.equal(s.messages.length,0);
 assert.equal(s.env.artisys.raw.prepare("SELECT count(*) n FROM sqlite_master WHERE name='licenses'").get().n,0,'nem chega ao banco');
});
test('sem instalador comercial publicado, não emite licença nem manda link quebrado',async t=>{
 const s=scenario(t),release=name=>async()=>Response.json({tag_name:'v1.0.6',assets:[{name,browser_download_url:'https://github.com/nutricionistaalmeidavh-spec/Almoxarifado/releases/download/v1.0.6/'+name}]});
 s.env.ALMOX_RELEASE_FETCH=release('ArtiSys-Almoxarifado-Setup-1.0.6.exe');
 const refused=await s.call(order({product:'ALMOXARIFADO'}));
 assert.equal(refused.status,503);assert.equal(refused.body.error,'product_unavailable');
 assert.equal(s.licenses().length,0);assert.equal(s.messages.length,0);
 s.env.ALMOX_RELEASE_FETCH=release('ArtiSys-Almoxarifado-Setup-1.0.6-Commercial.exe');
 assert.equal((await s.call(order({product:'ALMOXARIFADO'}))).status,201);
});

test('venda paga no site usa o número do pedido e segue a mesma regra de uma licença por pedido',async t=>{
 const s=scenario(t),orderRef='web-0eb763e1-3671-4386-bc74-081160317d65';
 assert.equal((await s.call(order({orderRef}))).status,201);
 assert.equal((await s.call(order({orderRef}))).body.repeated,true);
 assert.equal(s.licenses().length,1);
 for(const bad of ['web-1','web-0EB763E1-3671-4386-bc74-081160317d65','site-0eb763e1-3671-4386-bc74-081160317d65',orderRef+'0'])
  assert.equal((await s.call(order({orderRef:bad}))).status,400,bad);
});

test('painel lista as licenças com situação real, busca, filtro e páginas',async t=>{
 const s=scenario(t);
 await s.call(order());
 const code=codeIn(s.messages[0]);
 await s.call(order({orderRef:'ml-2000020132924053',product:'OFICINA',email:'outra@example.com'}));
 let {status,body}=await s.list();
 assert.equal(status,200);assert.equal(body.total,2);
 assert.deepEqual(body.licenses.map(x=>x.situation),['waiting','waiting']);
 assert.equal((await s.activate('PDV',code)).status,200);
 ({body}=await s.list({status:'active'}));
 assert.equal(body.total,1);
 const [row]=body.licenses;
 assert.equal(row.email,EMAIL);assert.equal(row.devices,1);assert.equal(row.orderRef,'ml-2000020132924052');assert.ok(row.activatedAt);
 assert.deepEqual(Object.keys(row).sort(),['activatedAt','computers','createdAt','devices','email','expiresAt','id','lastSeenAt','maxDevices','orderRef','product','situation','trial']);
 assert.deepEqual(row.computers.map(x=>x.id),['pc-principal-01']);
 assert.deepEqual(body.systems,[{product:'OFICINA',total:1,live:1},{product:'PDV',total:1,live:1}]);
 assert.ok(!JSON.stringify(body).includes(code));
 assert.equal((await s.list({q:'OUTRA@'})).body.licenses[0].product,'OFICINA');
 assert.equal((await s.list({q:'%'})).body.total,0,'curinga é tratado como texto');
 const pages=[await s.list({limit:1}),await s.list({limit:1,offset:1})].map(x=>x.body.licenses[0].id);
 assert.equal(new Set(pages).size,2);
 s.env.artisys.raw.prepare("UPDATE licenses SET expires_at='2020-01-01T00:00:00.000Z' WHERE product='OFICINA'").run();
 assert.deepEqual((await s.list({status:'ended'})).body.licenses.map(x=>x.situation),['expired']);
 assert.equal((await s.list({status:'waiting'})).body.total,0);
});
test('consulta recusa assinatura inválida, vencida, de outra rota ou parâmetro fora do limite',async t=>{
 const s=scenario(t);
 assert.equal((await s.list({}, {tamper:' '})).status,401);
 assert.equal((await s.list({}, {timestamp:String(Date.now()-6*60*1000)})).status,401);
 assert.equal((await handleRequest(new Request(CENTRAL+'/v1/agent/licenses',{method:'POST',body:'{"action":"licenses.list"}'}),s.env)).status,401);
 assert.equal((await handleRequest(new Request(CENTRAL+'/v1/agent/licenses'),s.env)).status,405);
 assert.equal((await s.list({action:'outra'})).status,400);
 assert.equal((await s.list({limit:500})).status,400);
 assert.equal((await s.list({}, {path:'/v1/agent/releases'})).status,400,'pedido de consulta não libera licença');
 assert.equal((await s.list()).body.total,0);
});

test('reenvio troca o código e só manda para o e-mail da própria licença',async t=>{
 const s=scenario(t);
 await s.call(order());
 const path='/v1/agent/licenses/resend',old=codeIn(s.messages[0]);
 const licenseId=s.env.artisys.raw.prepare('SELECT id FROM licenses').get().id;
 const resend=extra=>s.list({action:'licenses.resend',licenseId,...extra},{path});
 assert.equal((await resend()).status,429,'acabou de sair um código');
 const age=()=>s.env.artisys.raw.prepare("UPDATE activation_tokens SET created_at='2026-01-01T00:00:00.000Z'").run();
 age();
 const result=await resend({email:'invasor@example.com'});
 assert.deepEqual(result.body,{status:'reissued',licenseId,product:'PDV',delivery:{status:'sent'}});
 assert.equal(s.messages.length,2);assert.equal(s.messages[1].to,EMAIL);
 const fresh=codeIn(s.messages[1]);
 assert.ok(!JSON.stringify(result.body).includes(fresh));
 if(old!==fresh)assert.equal((await s.activate('PDV',old)).status,400);
 assert.equal((await s.activate('PDV',fresh)).status,200);
 assert.equal(s.licenses().length,1,'reenviar não cria outra licença');
 age();
 s.env.artisys.raw.prepare("UPDATE licenses SET status='SUSPENDED'").run();
 assert.equal((await resend()).status,409);
 assert.equal((await resend({licenseId:'license-00000000'})).status,404);
 assert.equal((await resend({licenseId:"x' OR 1=1"})).status,400);
 assert.equal((await resend({action:'licenses.list'})).status,400,'assinatura de consulta não reenvia');
 assert.equal((await handleRequest(new Request(CENTRAL+path,{method:'POST',body:'{}'}),s.env)).status,401);
 assert.equal(s.messages.length,2);
});

test('painel faz o que a tela da Central faz, com e-mail também para PDV',async t=>{
 const s=scenario(t),path='/v1/agent/licenses/manage';
 const manage=(action,extra={})=>s.list({action:'licenses.'+action,...extra},{path});
 const issued=await manage('issue',{product:'PDV',email:EMAIL,lifetime:true});
 assert.equal(issued.status,201);assert.equal(issued.body.delivery.status,'sent');
 assert.equal(s.messages[0].to,EMAIL);assert.equal(codeIn(s.messages[0]),issued.body.code);
 assert.equal((await manage('issue',{product:'PDV',email:EMAIL,lifetime:true})).status,409);
 assert.equal((await manage('issue',{product:'PDV',email:'b@example.com'})).status,400,'sem validade escolhida não vira vitalícia');
 assert.equal((await manage('issue',{product:'PDV_NEXUS_2',email:'b@example.com',lifetime:true})).status,400);
 assert.equal((await s.activate('PDV',issued.body.code)).status,200);
 const licenseId=issued.body.licenseId;
 const again=await manage('code',{licenseId});
 assert.equal(again.body.delivery.status,'sent');assert.equal(codeIn(s.messages.at(-1)),again.body.code);
 assert.match((await manage('recovery',{email:EMAIL,installationId:'pc-principal-01'})).body.code,/^\d{6}$/);
 for(const status of ['SUSPENDED','ACTIVE','CANCELLED']){assert.equal((await manage('status',{licenseId,status})).status,200);assert.equal(s.licenses()[0].status,status);}
 assert.equal((await manage('status',{licenseId,status:'APAGAR'})).status,400);
 assert.equal((await manage('status',{licenseId:"x/../../session",status:'ACTIVE'})).status,400);

 const pos=await manage('issue',{product:'WPPPROSPECTOR',email:EMAIL,expiresOn:'2099-01-31',maxDevices:2});
 assert.equal(pos.status,201);assert.equal(pos.body.expiresAt,'2099-01-31T23:59:59.999Z');
 assert.equal((await handleRequest(new Request(CENTRAL+'/v1/activation/verify',{method:'POST',body:JSON.stringify({product:'WPPPROSPECTOR',email:EMAIL,code:pos.body.code,installationId:'pc-crm-0001'})}),s.env)).status,200);
 assert.equal((await manage('limit',{licenseId:pos.body.licenseId,maxDevices:5})).status,200);
 let row=(await s.list({product:'WPPPROSPECTOR'})).body.licenses[0];
 assert.equal(row.maxDevices,5);
 assert.equal((await manage('device',{licenseId:pos.body.licenseId,installationId:row.computers[0].id})).status,200);
 row=(await s.list({product:'WPPPROSPECTOR'})).body.licenses[0];
 assert.equal(row.computers.length,0);
});
test('gestão pelo painel exige assinatura, e a tela da Central continua exigindo login',async t=>{
 const s=scenario(t),path='/v1/agent/licenses/manage',body=JSON.stringify({action:'licenses.issue',product:'PDV',email:EMAIL,lifetime:true});
 assert.equal((await handleRequest(new Request(CENTRAL+path,{method:'POST',body}),s.env)).status,401);
 assert.equal((await s.list({action:'licenses.issue',product:'PDV',email:EMAIL,lifetime:true},{path,tamper:' '})).status,401);
 for(const [method,route] of [['GET','/v1/admin/licenses'],['POST','/v1/admin/licenses'],['POST','/v1/admin/recovery']])
  assert.equal((await handleRequest(new Request(CENTRAL+route,{method,...(method==='POST'?{body}:{})}),s.env)).status,401,route);
 assert.equal((await s.list({},{path})).status,400,'assinatura de consulta não administra');
 assert.equal((await s.list()).body.total,0);
});
