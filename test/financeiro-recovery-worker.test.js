const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {generateKeyPairSync,sign}=require('node:crypto');
const base='/v1/financeiro/password-recovery';
const email='financeiro@example.test',challenge='a'.repeat(64),id='LICENSE-test';
function database(){
 const sql=new DatabaseSync(':memory:');
 const db={prepare(query){function stmt(args){return {async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};},async first(){return sql.prepare(query).get(...args);}};}return {...stmt([]),bind(...args){return stmt(args);}};},async batch(statements){sql.exec('BEGIN');try{for(const s of statements)await s.run();sql.exec('COMMIT');}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql};
}
test('Financeiro accepts only signed unexpired product proof',async()=>{
 const {verifyFinanceProof}=await import('../cloudflare/account/src/financeiro-recovery.mjs');
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const key=publicKey.export({type:'spki',format:'der'}).toString('base64');
 const p={product:'artisys-financeiro',licenseId:id,type:'PERPETUAL',issuedAt:new Date().toISOString(),recoveryEmail:email};
 const sig=sign(null,Buffer.from(JSON.stringify(p)),privateKey).toString('base64url');
 const proof=payload=>Buffer.from(JSON.stringify({payload,signature:sig})).toString('base64url');
 assert.deepEqual(await verifyFinanceProof(proof(p),Date.now(),[key]),p);
 assert.equal(await verifyFinanceProof(proof({...p,recoveryEmail:'attacker@example.test'}),Date.now(),[key]),null);
 assert.equal(await verifyFinanceProof(proof({...p,product:'other'}),Date.now(),[key]),null);
});
test('Financeiro recovery requires bound email, authorized relay, correct code, one-time consumption',async()=>{
 const {handleFinanceRecovery}=await import('../cloudflare/account/src/financeiro-recovery.mjs');
 const {db,sql}=database();let sent=null;
 const opts={adminAuthorized:async()=>true,readBody:r=>r.json(),verifyProof:async proof=>proof==='signed'?{licenseId:id,recoveryEmail:email}:null};
 const env={DB:db,RECOVERY_PEPPER:'test-only',MAIL_RELAY_FETCH:async(url,options)=>{
  sent=JSON.parse(options.body);const res=await call(base+'/relay-authorize',sent);
  assert.equal((await res.json()).authorized,true);
  assert.equal((await call(base+'/relay-authorize',sent)).status,403);
  return new Response(JSON.stringify({accepted:true}),{status:202});
 }};
 function call(path,body){const url=new URL('https://example.test'+path);return handleFinanceRecovery(new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env,url,opts);}
 const request={proof:'signed',email,challenge};
 try{
  assert.equal((await call(base+'/request',{...request,email:'attacker@example.test'})).status,202);assert.equal(sent,null);
  assert.equal((await call(base+'/request',{...request,proof:'invalid'})).status,202);assert.equal(sent,null);
  assert.equal((await call(base+'/request',request)).status,202);assert.ok(sent);
  assert.equal((await call(base+'/request',request)).status,429);
  assert.equal((await call(base+'/confirm',{...request,code:sent.code,challenge:'b'.repeat(64)})).status,400);
  const wrong=sent.code==='000000'?'111111':'000000';
  assert.equal((await call(base+'/confirm',{...request,code:wrong})).status,400);
  assert.equal((await (await call(base+'/confirm',{...request,code:sent.code})).json()).verified,true);
  assert.equal((await call(base+'/confirm',{...request,code:sent.code})).status,400);
 }finally{sql.close();}
});
