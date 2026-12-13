import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare/oficina-password-mailer/worker.mjs';

test('OTP relay must use Cloudflare-supported manual redirects and send only after authorization',async()=>{
 const originalFetch=globalThis.fetch;
 const messages=[];
 let calls=0;
 globalThis.fetch=async(url,options)=>{
   calls++;
   assert.match(url,/pdv-artisys\.sistema-artisys\.workers\.dev\/v1\/password-recovery\/relay-authorize/);
   assert.equal(options.method,'POST');
   assert.equal(options.redirect,'manual','Cloudflare Workers runtime rejects redirect:error');
   return Response.json({authorized:true});
 };
 try{
  const payload={email:'owner@example.com',installationId:'oficina-qa-0001',
    code:'123456',issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const request=new Request('https://oficina-mail.artisys.dev/send',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)
  });
  const response=await worker.fetch(request,{EMAIL:{send:async message=>messages.push(message)}});
  assert.equal(response.status,202);
  assert.deepEqual(await response.json(),{accepted:true});
  assert.equal(calls,1);
  assert.equal(messages.length,1);
  assert.equal(messages[0].to,payload.email);
  assert.match(messages[0].text,/Valido por 48 horas/);
 }finally{globalThis.fetch=originalFetch;}
});

test('OTP relay rejects invalid signature before making any outbound request',async()=>{
 const originalFetch=globalThis.fetch;let called=false;
 globalThis.fetch=async()=>{called=true;throw Error('Should not call')};
 try{
  const response=await worker.fetch(new Request('https://oficina-mail.artisys.dev/send',{
   method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({email:'qa@example.com',installationId:'oficina-qa-0001',
      code:'123456',issuedAt:new Date().toISOString(),signature:'bad'})
  }),{EMAIL:{send:async()=>{throw Error('Should not send')}}});
  assert.equal(response.status,400);assert.equal(called,false);
 }finally{globalThis.fetch=originalFetch;}
});

test('Loja Roupas sends transactional welcome only when center grants a one-time ticket',async()=>{
 const originalFetch=globalThis.fetch;
 const messages=[];
 globalThis.fetch=async(url,opts)=>{
  assert.match(url,/v1\/license-welcome\/relay-authorize$/);
  assert.equal(opts.redirect,'manual');
  return Response.json({authorized:true});
 };
 try{
  const payload={email:'comprador@example.com',licenseId:'license-123456789',code:'123456',
   codeExpiresAt:new Date(Date.now()+3600000).toISOString(),issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const response=await worker.fetch(new Request('https://oficina-mail.artisys.dev/welcome',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)
  }),{EMAIL:{send:async msg=>messages.push(msg)}});
  assert.equal(response.status,202);
  assert.equal(messages.length,1);
  assert.match(messages[0].subject,/Loja Roupas/);
  assert.match(messages[0].text,/123456/);
  assert.equal(messages[0].to,payload.email);
  assert.match(messages[0].text,/https:\/\/pdv-artisys\.sistema-artisys\.workers\.dev\/download\/loja-roupas/);
  assert.match(messages[0].text,/https:\/\/pdv-artisys\.sistema-artisys\.workers\.dev\/manual\/loja-roupas\.pdf/);
  assert.match(messages[0].text,/não emite nota fiscal/);
  assert.doesNotMatch(messages[0].text,/\\n/,'sem \\n literal no texto do e-mail');
 }finally{globalThis.fetch=originalFetch;}
});


test('Almoxarifado welcome includes commercial direct installer, PDF manual, code and steps',async()=>{
 const originalFetch=globalThis.fetch;
 const sent=[];
 globalThis.fetch=async(url,opts)=>{
  assert.match(url,/\/v1\/license-welcome\/relay-authorize$/);
  assert.equal(JSON.parse(opts.body).product,'ALMOXARIFADO');
  return Response.json({authorized:true,product:'ALMOXARIFADO'});
 };
 try{
  const payload={email:'client@example.com',licenseId:'license-123456789',product:'ALMOXARIFADO',code:'123456',
    codeExpiresAt:new Date(Date.now()+3600000).toISOString(),issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const response=await worker.fetch(new Request('https://oficina-mail.artisys.dev/welcome-almoxarifado',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)
  }),{EMAIL:{send:async msg=>sent.push(msg)}});
  assert.equal(response.status,202);
  assert.equal(sent.length,1);
  assert.match(sent[0].subject,/ArtiSys Almoxarifado/);
  assert.match(sent[0].text,/123456/);
  assert.match(sent[0].text,/https:\/\/pdv-artisys\.sistema-artisys\.workers\.dev\/download\/almoxarifado/);
  assert.match(sent[0].text,/https:\/\/pdv-artisys\.sistema-artisys\.workers\.dev\/manual\/almoxarifado\.pdf/);
  assert.match(sent[0].text,/administrador/i);
  assert.equal(sent[0].to,payload.email);
 }finally{globalThis.fetch=originalFetch;}
});

test('Almoxarifado email is not sent unless the Central authorizes the product',async()=>{
 const originalFetch=globalThis.fetch;
 let sent=0;
 globalThis.fetch=async()=>Response.json({authorized:true,product:'LOJA_ROUPAS'});
 try{
  const payload={email:'client@example.com',licenseId:'license-123456789',product:'ALMOXARIFADO',code:'123456',
    codeExpiresAt:new Date(Date.now()+3600000).toISOString(),issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const response=await worker.fetch(new Request('https://oficina-mail.artisys.dev/welcome-almoxarifado',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)
  }),{EMAIL:{send:async()=>sent++}});
  assert.equal(response.status,403);
  assert.equal(sent,0);
 }finally{globalThis.fetch=originalFetch;}
});

test('PetShop: email automático contém código, instruções, instalador e PDF corretos',async()=>{
 const original=globalThis.fetch, sent=[];
 try{
  globalThis.fetch=async()=>Response.json({authorized:true,product:'PETSHOP'});
  const payload={email:'petshop@example.com',licenseId:'license-petshop-123',product:'PETSHOP',code:'123456',codeExpiresAt:new Date(Date.now()+172800000).toISOString(),issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const response=await worker.fetch(new Request('https://oficina-mail.artisys.dev/welcome-petshop',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)}),{EMAIL:{send:async(m)=>sent.push(m)}});
  assert.equal(response.status,202);assert.equal(sent.length,1);assert.equal(sent[0].to,payload.email);
  assert.match(sent[0].text,/123456/);assert.match(sent[0].text,/\/download\/petshop/);assert.match(sent[0].text,/\/manual\/petshop\.pdf/);
 }finally{globalThis.fetch=original;}
});

test('Financeiro recovery relay checks authorization before delivering one-time code',async()=>{
 const originalFetch=globalThis.fetch,messages=[];
 const payload={email:'financeiro@example.test',licenseId:'LICENSE-test',challenge:'a'.repeat(64),ticket:'b'.repeat(64),code:'123456'};
 let authorized=false;
 globalThis.fetch=async(url,options)=>{
  assert.match(url,/\/v1\/financeiro\/password-recovery\/relay-authorize$/);
  assert.equal(options.redirect,'manual');
  assert.deepEqual(JSON.parse(options.body),payload);
  return Response.json({authorized});
 };
 const req=()=>new Request('https://oficina-mail.artisys.dev/financeiro-recovery',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
 const env={EMAIL:{send:async msg=>messages.push(msg)}};
 try{
  assert.equal((await worker.fetch(req(),env)).status,403);
  assert.equal(messages.length,0);
  authorized=true;
  assert.equal((await worker.fetch(req(),env)).status,202);
  assert.equal(messages.length,1);
  assert.equal(messages[0].to,payload.email);
  assert.match(messages[0].text,/123456/);
  assert.match(messages[0].text,/15 minutos/);
 }finally{globalThis.fetch=originalFetch;}
});

test('POSPDV welcome and recovery mail use the right product after authorization',async()=>{
 const original=globalThis.fetch,sent=[];
 try{
  globalThis.fetch=async()=>Response.json({authorized:true,product:'POSPDV'});
  const payload={email:'pospdv@example.com',licenseId:'license-pospdv-123',product:'POSPDV',code:'123456',codeExpiresAt:new Date(Date.now()+172800000).toISOString(),issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const env={EMAIL:{send:async m=>sent.push(m)}};
  const req=(route,data)=>new Request('https://oficina-mail.artisys.dev'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await worker.fetch(req('/welcome-pospdv',payload),env)).status,202);
  assert.match(sent[0].text,/\/download\/pospdv/);
  assert.equal((await worker.fetch(req('/send',{email:payload.email,installationId:'pospdv-12345',code:payload.code,issuedAt:payload.issuedAt,signature:payload.signature}),env)).status,202);
  assert.match(sent[1].subject,/POSPDV/);
 }finally{globalThis.fetch=original;}
});

test('MARKETPDV welcome and recovery mail use the right product after authorization',async()=>{
 const original=globalThis.fetch,sent=[];
 try{
  globalThis.fetch=async()=>Response.json({authorized:true,product:'MARKETPDV'});
  const payload={email:'marketpdv@example.com',licenseId:'license-marketpdv-123',product:'MARKETPDV',code:'123456',codeExpiresAt:new Date(Date.now()+172800000).toISOString(),issuedAt:new Date().toISOString(),signature:'a'.repeat(64)};
  const env={EMAIL:{send:async m=>sent.push(m)}};
  const req=(route,data)=>new Request('https://oficina-mail.artisys.dev'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await worker.fetch(req('/welcome-marketpdv',payload),env)).status,202);
  assert.match(sent[0].text,/\/download\/marketpdv/);
  assert.equal((await worker.fetch(req('/send',{email:payload.email,installationId:'marketpdv-12345',code:payload.code,issuedAt:payload.issuedAt,signature:payload.signature}),env)).status,202);
  assert.match(sent[1].subject,/MarketPDV/);
 }finally{globalThis.fetch=original;}
});
