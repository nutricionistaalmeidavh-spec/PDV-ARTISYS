const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const {generateKeyPairSync,createHash,sign,randomBytes}=require('node:crypto');
// Minimal encoder for a synthetic authenticator fixture, not application code.
function cbor(x){
  const head=(kind,len)=>len<24?Buffer.from([kind|len]):len<=255?Buffer.from([kind|24,len]):Buffer.from([kind|25,len>>8,len&255]);
  if(Number.isInteger(x))return x>=0?head(0,x):head(32,-1-x);
  if(Buffer.isBuffer(x))return Buffer.concat([head(64,x.length),x]);
  if(typeof x==='string'){const b=Buffer.from(x);return Buffer.concat([head(96,b.length),b]);}
  if(x instanceof Map)return Buffer.concat([head(160,x.size),...[...x.entries()].flatMap(([k,v])=>[cbor(k),cbor(v)])]);
  throw Error('Unsupported fixture');
}

test('WebAuthn: signed login, scope and user verification, one-use challenge, revocation and password fallback',async()=>{
  const {handleRequest,D1AccountStore}=await import('../cloudflare/account/src/worker.mjs');
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
  try{
    const make=(query,params=[])=>({
      bind:(...args)=>make(query,args),
      first:async()=>db.prepare(query).get(...params)||null,
      all:async()=>({results:db.prepare(query).all(...params)}),
      run:async()=>({meta:{changes:Number(db.prepare(query).run(...params).changes)}})
    });
    const DB={prepare:make,async batch(queries){
      db.exec('BEGIN');try{const out=[];for(const x of queries)out.push(await x.run());db.exec('COMMIT');return out;}
      catch(e){db.exec('ROLLBACK');throw e;}
    }};
    await new D1AccountStore(DB).ensureSchema();
    db.exec(readFileSync('cloudflare/account/migrations/0007_admin_passkeys.sql','utf8'));
    const site='https://central.example.test';
    const env={DB,ADMIN_TOKEN:'password-isolated-test-only',NEXUS_TRIAL_PEPPER:'isolated-test-pepper-no-real-user',ADMIN_PASSKEY_ORIGIN:site};
    const base='/v1/admin/passkeys/';
    const req=(path,{data,cookie,origin=site,override}={})=>handleRequest(new Request(site+path,{
      method:data===undefined?'GET':'POST',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},
      ...(data===undefined?{}:{body:JSON.stringify(data)})
    }),override||env);
    const session=res=>res.headers.get('set-cookie')?.split(';')[0];
    const pass=await req('/v1/admin/session',{data:{token:env.ADMIN_TOKEN}});
    assert.equal(pass.status,204);
    const adminCookie=session(pass);
    assert.equal((await req(base+'register-options',{data:{password:env.ADMIN_TOKEN}})).status,401);
    assert.equal((await req(base+'register-options',{cookie:adminCookie,data:{password:'wrong'}})).status,401);
    assert.equal((await req(base+'login-options',{origin:'https://wrong.example',data:{}})).status,403);
    assert.equal((await req(base+'login-options',{data:{},override:{...env,ADMIN_PASSKEY_ORIGIN:''}})).status,404);
    const options=await (await req(base+'register-options',{cookie:adminCookie,data:{password:env.ADMIN_TOKEN}})).json();
    const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const jwk=publicKey.export({format:'jwk'}),id=randomBytes(32);
    const cose=cbor(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]]));
    const rpid=createHash('sha256').update(new URL(site).hostname).digest();
    const dataFor=(type,challenge,origin=site)=>Buffer.from(JSON.stringify({type,challenge,origin,crossOrigin:false}));
    const regData=Buffer.concat([rpid,Buffer.from([0x45,0,0,0,0]),Buffer.alloc(16),Buffer.from([0,id.length]),id,cose]);
    const attestation=cbor(new Map([['fmt','none'],['attStmt',new Map()],['authData',regData]]));
    const credentialId=id.toString('base64url');
    const cred={id:credentialId,rawId:credentialId,type:'public-key',clientExtensionResults:{}};
    const enroll={id:options.id,label:'Chave de teste',response:{...cred,response:{
      clientDataJSON:dataFor('webauthn.create',options.options.challenge).toString('base64url'),
      attestationObject:attestation.toString('base64url')
    }}};
    const second=session(await req('/v1/admin/session',{data:{token:env.ADMIN_TOKEN}}));
    assert.equal((await req(base+'register',{cookie:second,data:enroll})).status,400);
    assert.equal((await req(base+'register',{cookie:adminCookie,data:enroll})).status,201);
    assert.equal((await req(base+'register',{cookie:adminCookie,data:enroll})).status,400);
    const signed=async({flags=5,origin=site}={})=>{
      const offer=await (await req(base+'login-options',{data:{}})).json();
      const cd=dataFor('webauthn.get',offer.options.challenge,origin);
      const auth=Buffer.concat([rpid,Buffer.from([flags,0,0,0,1])]);
      const signature=sign('sha256',Buffer.concat([auth,createHash('sha256').update(cd).digest()]),privateKey);
      return {id:offer.id,response:{...cred,response:{userHandle:options.options.user.id,
        clientDataJSON:cd.toString('base64url'),authenticatorData:auth.toString('base64url'),signature:signature.toString('base64url')}}};
    };
    assert.equal((await req(base+'login',{data:await signed({flags:1})})).status,401);
    assert.equal((await req(base+'login',{data:await signed({origin:'https://wrong.example'})})).status,401);
    const actual=await signed();
    const result=await req(base+'login',{data:actual});
    assert.equal(result.status,204);
    assert.match(result.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
    assert.equal((await req(base+'login',{data:actual})).status,400);
    const keyCookie=session(result);
    assert.equal((await req(base+'list',{cookie:keyCookie})).status,200);
    assert.equal((await req(base+'remove',{cookie:adminCookie,data:{id:credentialId,password:env.ADMIN_TOKEN}})).status,200);
    assert.equal((await req(base+'list',{cookie:keyCookie})).status,401);
    assert.equal((await req(base+'list',{cookie:adminCookie})).status,200);
    assert.equal((await req('/v1/admin/session',{data:{token:env.ADMIN_TOKEN}})).status,204);
  }finally{db.close();}
});
