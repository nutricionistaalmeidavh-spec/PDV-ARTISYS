// Liberação automática pedida pelo Agente Mercado Livre depois que o comprador informa o e-mail.
// Os dois Workers ficam em contas Cloudflare diferentes. Por isso não há segredo compartilhado:
// o agente assina cada pedido com a chave privada dele e aqui só existe a chave PÚBLICA.
// Trocar por null desliga a rota.
export const AGENT_RELEASE_PUBLIC_JWK={kty:'EC',crv:'P-256',x:'d5m8uZFjLIJDBFGwgRvUgZQEUHe_VDQMNsOaS5c3hl0',y:'Ix7h1dowyVr2RBFn4w0Gx-OgVbzttAMpciUNaYrIGzw'};

export const AGENT_RELEASE_PATH='/v1/agent/releases';
const MAX_SKEW_MS=5*60*1000;
const PENDING_LEASE_MS=2*60*1000;
// ml-: venda do Mercado Livre. web-: venda paga no site, com o número do pedido da central de pagamentos.
const ORDER_REF=/^(?:ml-\d{6,24}|web-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;

function bytesFromBase64Url(value){
  const base=String(value||'').replace(/-/g,'+').replace(/_/g,'/');
  return Uint8Array.from(atob(base.padEnd(Math.ceil(base.length/4)*4,'=')),char=>char.charCodeAt(0));
}
async function validSignature(jwk,{timestamp,raw,signature}){
  if(!/^\d{13}$/.test(timestamp)||Math.abs(Date.now()-Number(timestamp))>MAX_SKEW_MS)return false;
  if(!/^[A-Za-z0-9_-]{86}$/.test(signature))return false;
  try{
    const key=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y,ext:true},{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    return await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,bytesFromBase64Url(signature),new TextEncoder().encode(timestamp+'.'+raw));
  }catch{return false}
}
/** Data em que a licença vence, contada no fim do dia. Vazio só é aceito quando o pedido diz "lifetime". */
function expiryFrom(body){
  if(body.lifetime===true)return body.expiresOn?undefined:null;
  const match=/^\d{4}-\d{2}-\d{2}$/.test(String(body.expiresOn||''));
  const date=match?new Date(body.expiresOn+'T23:59:59.999Z'):null;
  return date&&!Number.isNaN(date.getTime())&&date.getTime()>Date.now()?date.toISOString():undefined;
}
const publicResult=(record,extra={})=>({status:'released',orderRef:record.orderRef,licenseId:record.licenseId,product:record.product,expiresAt:record.expiresAt||null,delivery:{status:record.deliveryStatus},...extra});

/**
 * Um pedido (Mercado Livre ou site) libera no máximo uma licença. Repetir a chamada não cria outra:
 * se o e-mail já saiu, devolve o mesmo resultado; se não saiu, renova o código e tenta de novo.
 * O código de ativação só vai no e-mail, nunca na resposta.
 */
export async function handleAgentRelease({request,env,json,store,normalizeEmail,products,issue,reissue}){
  const jwk=env.AGENT_RELEASE_PUBLIC_JWK||AGENT_RELEASE_PUBLIC_JWK;
  if(!jwk)return json({error:'agent_release_disabled'},503);
  if(request.method!=='POST')return json({error:'method_not_allowed'},405);
  const raw=await request.text();
  if(raw.length>4096)return json({error:'payload_too_large'},413);
  const authorized=await validSignature(jwk,{raw,timestamp:String(request.headers.get('x-artisys-timestamp')||''),signature:String(request.headers.get('x-artisys-signature')||'')});
  if(!authorized)return json({error:'unauthorized'},401);
  let body;try{body=JSON.parse(raw)}catch{return json({error:'invalid_json'},400)}
  const orderRef=String(body?.orderRef||''),email=normalizeEmail(body?.email),product=String(body?.product||''),expiresAt=expiryFrom(body||{});
  if(!ORDER_REF.test(orderRef)||!email||email.length>254||!products.includes(product)||expiresAt===undefined)return json({error:'invalid_release'},400);

  const db=await store();
  const now=new Date().toISOString();
  const prior=await db.findAgentRelease(orderRef);
  if(prior&&(prior.email!==email||prior.product!==product))return json({error:'order_already_released'},409);
  if(prior?.licenseId){
    if(prior.deliveryStatus==='sent')return json(publicResult(prior,{repeated:true}));
    const delivery=await reissue({db,env,licenseId:prior.licenseId,email,product});
    if(!delivery)return json({error:'license_not_active'},409);
    await db.finishAgentRelease({orderRef,licenseId:prior.licenseId,expiresAt:prior.expiresAt,deliveryStatus:delivery.status,updatedAt:now});
    return json(publicResult({...prior,deliveryStatus:delivery.status},{repeated:true}));
  }
  if(!await db.claimAgentRelease({orderRef,email,product,now,staleBefore:new Date(Date.now()-PENDING_LEASE_MS).toISOString()}))return json({error:'release_in_progress'},409);
  if(await db.findActiveLicense(email,product)){
    await db.dropAgentRelease(orderRef);
    return json({error:'active_license_exists'},409);
  }
  let issued;
  try{issued=await issue({db,env,email,product,expiresAt})}
  catch(error){await db.dropAgentRelease(orderRef);throw error}
  if(issued.error){await db.dropAgentRelease(orderRef);return json({error:issued.error},503)}
  await db.finishAgentRelease({orderRef,licenseId:issued.licenseId,expiresAt,deliveryStatus:issued.delivery.status,updatedAt:now});
  return json(publicResult({orderRef,licenseId:issued.licenseId,product,expiresAt,deliveryStatus:issued.delivery.status}),201);
}

export const AGENT_LICENSES_PATH='/v1/agent/licenses';
const LICENSE_FILTERS=['all','active','waiting','ended'];

/**
 * Consulta do painel ArtiSys, só leitura e com a mesma assinatura da liberação.
 * "action" impede que um pedido assinado para outra rota sirva aqui, e vice-versa.
 * Não devolve código de ativação nem metadados. O identificador do computador vai junto porque é ele que o dono desvincula.
 */
export async function handleAgentLicenses({request,env,json,store}){
  const jwk=env.AGENT_RELEASE_PUBLIC_JWK||AGENT_RELEASE_PUBLIC_JWK;
  if(!jwk)return json({error:'agent_release_disabled'},503);
  if(request.method!=='POST')return json({error:'method_not_allowed'},405);
  const raw=await request.text();
  if(raw.length>4096)return json({error:'payload_too_large'},413);
  const authorized=await validSignature(jwk,{raw,timestamp:String(request.headers.get('x-artisys-timestamp')||''),signature:String(request.headers.get('x-artisys-signature')||'')});
  if(!authorized)return json({error:'unauthorized'},401);
  let body;try{body=JSON.parse(raw)}catch{return json({error:'invalid_json'},400)}
  const q=String(body?.q||'').trim().toLowerCase(),product=String(body?.product||''),status=String(body?.status||'all'),limit=body?.limit??30,offset=body?.offset??0;
  if(body?.action!=='licenses.list'||q.length>120||!/^[A-Z0-9_]{0,40}$/.test(product)||!LICENSE_FILTERS.includes(status)
    ||!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(offset)||offset<0||offset>100000)return json({error:'invalid_query'},400);
  const db=await store();
  const now=new Date().toISOString();
  const [page,systems]=await Promise.all([db.listLicensesForPanel({q,product,status,limit,offset,now}),db.countLicensesByProduct(now)]);
  return json({...page,systems});
}

export const AGENT_RESEND_PATH='/v1/agent/licenses/resend';
const RESEND_COOLDOWN_MS=60*1000;

/**
 * Reenvio pedido pelo dono no painel. O destino é sempre o e-mail já gravado na licença:
 * quem pede informa só o identificador e não consegue mandar o código para outro endereço.
 */
export async function handleAgentResend({request,env,json,store,products,reissue}){
  const jwk=env.AGENT_RELEASE_PUBLIC_JWK||AGENT_RELEASE_PUBLIC_JWK;
  if(!jwk)return json({error:'agent_release_disabled'},503);
  if(request.method!=='POST')return json({error:'method_not_allowed'},405);
  const raw=await request.text();
  if(raw.length>4096)return json({error:'payload_too_large'},413);
  const authorized=await validSignature(jwk,{raw,timestamp:String(request.headers.get('x-artisys-timestamp')||''),signature:String(request.headers.get('x-artisys-signature')||'')});
  if(!authorized)return json({error:'unauthorized'},401);
  let body;try{body=JSON.parse(raw)}catch{return json({error:'invalid_json'},400)}
  const licenseId=String(body?.licenseId||'');
  if(body?.action!=='licenses.resend'||!/^license-[a-f0-9-]{8,64}$/.test(licenseId))return json({error:'invalid_resend'},400);
  const db=await store(),license=await db.findLicenseById(licenseId),now=Date.now();
  if(!license)return json({error:'license_not_found'},404);
  if(license.status!=='ACTIVE'||(license.expiresAt&&Date.parse(license.expiresAt)<=now))return json({error:'license_not_active'},409);
  if(!products.includes(license.product))return json({error:'product_not_supported'},409);
  const last=Date.parse(await db.lastActivationCodeAt(licenseId)||'');
  if(now-last<RESEND_COOLDOWN_MS)return json({error:'resend_too_soon'},429);
  const delivery=await reissue({db,env,licenseId,email:license.email,product:license.product});
  if(!delivery)return json({error:'license_not_active'},409);
  return json({status:'reissued',licenseId,product:license.product,delivery:{status:delivery.status}});
}

export const AGENT_MANAGE_PATH='/v1/agent/licenses/manage';
const LICENSE_ID=/^license-[a-f0-9-]{8,64}$/;

/**
 * As ações da tela da Central, pedidas pelo dono no painel do Mercado Livre depois de confirmar Face ID ou senha.
 * Só traduz o pedido assinado para a mesma rota que a tela usa: nenhuma regra de licença mora aqui.
 * Ao contrário da liberação do agente, devolve o código, porque o dono às vezes manda ele mesmo ao cliente.
 */
export async function handleAgentManage({request,env,json,products,run,deliver}){
  const jwk=env.AGENT_RELEASE_PUBLIC_JWK||AGENT_RELEASE_PUBLIC_JWK;
  if(!jwk)return json({error:'agent_release_disabled'},503);
  if(request.method!=='POST')return json({error:'method_not_allowed'},405);
  const raw=await request.text();
  if(raw.length>4096)return json({error:'payload_too_large'},413);
  const authorized=await validSignature(jwk,{raw,timestamp:String(request.headers.get('x-artisys-timestamp')||''),signature:String(request.headers.get('x-artisys-signature')||'')});
  if(!authorized)return json({error:'unauthorized'},401);
  let body;try{body=JSON.parse(raw)}catch{return json({error:'invalid_json'},400)}
  const invalid=()=>json({error:'invalid_action'},400);
  if(body?.action==='licenses.issue'){
    const expiry=expiryFrom(body);
    if(!products.includes(body.product)||expiry===undefined)return invalid();
    const response=await run('POST','/v1/admin/licenses',{email:body.email,product:body.product,expiresAt:expiry?body.expiresOn:null,...(body.product==='WPPPROSPECTOR'?{maxDevices:body.maxDevices??3}:{})});
    return withDelivery(response,json,data=>deliver({...data,createdAt:new Date().toISOString()}));
  }
  if(body?.action==='licenses.recovery')return run('POST','/v1/admin/recovery',{email:body.email,installationId:body.installationId});
  const id=String(body?.licenseId||'');
  if(!LICENSE_ID.test(id))return invalid();
  const path='/v1/admin/licenses/'+id;
  if(body.action==='licenses.code')return withDelivery(await run('POST',path+'/activation-code',{}),json,data=>deliver({...data,licenseId:id,createdAt:new Date().toISOString()}));
  if(body.action==='licenses.status'&&['ACTIVE','SUSPENDED','CANCELLED'].includes(body.status))return run('PATCH',path,{status:body.status});
  if(body.action==='licenses.limit'&&Number.isInteger(body.maxDevices))return run('PATCH',path,{maxDevices:body.maxDevices});
  if(body.action==='licenses.device'&&typeof body.installationId==='string'&&body.installationId)return run('DELETE',path+'/installations/'+encodeURIComponent(body.installationId));
  return invalid();
}
/** A tela antiga não manda e-mail de PDV, Oficina e CRM; pelo painel, todos saem com e-mail. */
async function withDelivery(response,json,send){
  if(!response.ok)return response;
  const data=await response.json();
  const delivery=data.delivery||await send(data).catch(()=>({status:'failed'}));
  return json({...data,delivery:{status:delivery?.status||'failed'}},response.status);
}
