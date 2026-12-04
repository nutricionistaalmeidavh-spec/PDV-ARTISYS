const assert=require('node:assert/strict');
const test=require('node:test');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const ID='plus-162d3a2a-8db9-4dc1-91e4-8152b41e64c9';
const ID2='plus-162d3a2a-8db9-4dc1-91e4-8152b41e64aa';
const root='https://central.example/v1/pdv-plus/';
test('verificação real com SQLite: reusa conta, assina comprovante, consome código e separa Oficina',async t=>{
  const {handleRequest,D1AccountStore}=await import('../cloudflare/account/src/worker.mjs');
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  const mk=(query,args=[])=>({
    bind:(...params)=>mk(query,params),
    run:async()=>({meta:{changes:Number(sql.prepare(query).run(...args).changes)}}),
    first:async()=>sql.prepare(query).get(...args)||null,
    all:async()=>({results:sql.prepare(query).all(...args)})
  });
  const db={prepare:mk,async batch(stmts){
    sql.exec('BEGIN');
    try{const r=[];for(const st of stmts)r.push(await st.run());sql.exec('COMMIT');return r;}
    catch(e){sql.exec('ROLLBACK');throw e;}
  }};
  const account=new D1AccountStore(db);
  await account.ensureSchema();
  sql.exec(readFileSync('cloudflare/account/migrations/0006_pdv_plus_registration.sql','utf8'));
  sql.exec("INSERT INTO accounts VALUES ('oficina-account','teste@example.com','2026-01-01'); INSERT INTO licenses(id,account_id,product,status,created_at) VALUES ('oficina-license','oficina-account','OFICINA','ACTIVE','2026-01-01');");
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const config={DB:db,ACCOUNT_STORE:account,PDV_PLUS_REGISTRATION_ENABLED:'true',NEXUS_TRIAL_PEPPER:'mock-long-pepper-for-local-testing',
    NEXUS_LICENSE_SIGNING_JWK:await crypto.subtle.exportKey('jwk',keys.privateKey)};
  const post=(path,body)=>handleRequest(new Request(root+path,{method:'POST',headers:{'cf-connecting-ip':'203.0.113.8'},body:JSON.stringify(body)}),config);
  let sent;
  config.PDV_PLUS_MAIL_FETCH=async(url,opts)=>{
    assert.match(url,/oficina-mail\.artisys\.dev\/pdv-plus$/);
    const payload=JSON.parse(opts.body);
    const auth=await post('relay-authorize',payload);
    assert.deepEqual(await auth.json(),{authorized:true});
    assert.deepEqual(await (await post('relay-authorize',payload)).json(),{authorized:false});
    sent=payload;
    return Response.json({accepted:true},{status:202});
  };
  let r=await post('seen',{installationId:ID,version:'0.6.9',hostname:'PRIVATE',ip:'127.0.0.1'});
  assert.equal(r.status,202);
  const {listPlusInstallations}=await import('../cloudflare/account/src/plus-registration.mjs');
  assert.equal((await listPlusInstallations(config))[0].status,'AGUARDANDO_VERIFICACAO');
  r=await post('request',{installationId:ID,email:'Teste@Example.com'});
  assert.equal(r.status,202);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM licenses WHERE product='PDV_PLUS'").get().n,0);
  for(const installationId of [ID2,ID]){
    const code=installationId===ID?String((Number(sent.code)+1)%1000000).padStart(6,'0'):sent.code;
    assert.equal((await post('confirm',{installationId,email:sent.email,code})).status,400);
  }
  const [confA,confB]=await Promise.all([1,2].map(()=>post('confirm',{installationId:ID,email:sent.email,code:sent.code})));
  assert.equal([confA,confB].filter(x=>x.status===201).length,1);
  const {receipt}=await (confA.status===201?confA:confB).json();
  assert.equal(receipt.payload.product,'PDV_PLUS');
  assert.equal(receipt.payload.email,undefined);
  assert.deepEqual(await (await post('check',{installationId:ID,receipt})).json(),{active:true});
  assert.equal((await listPlusInstallations(config))[0].status,'LIBERADO');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,1);
  assert.equal(sql.prepare('SELECT status FROM licenses WHERE id=?').get('oficina-license').status,'ACTIVE');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM plus_challenges').get().n,0);
  assert.equal(sql.prepare('SELECT subject FROM plus_rate LIMIT 1').get().subject.includes('203.0.113.8'),false);
  await account.setLicenseStatus(receipt.payload.licenseId,'SUSPENDED');
  assert.deepEqual(await (await post('check',{installationId:ID,receipt})).json(),{active:false});
  assert.equal((await listPlusInstallations(config))[0].status,'LICENCA_INATIVA');
  assert.equal((await handleRequest(new Request('https://central.example/v1/admin/pdv-plus/installations'),config)).status,401);
});
