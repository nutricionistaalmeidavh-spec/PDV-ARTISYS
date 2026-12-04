export const passkeyLoginMarkup='<button id="passkey-login" type="button" hidden>Entrar com chave de acesso / Face ID</button>';
export const passkeyAdminMarkup=`<section id="passkey-settings" class="card" hidden>
  <h2>Chaves de acesso da Central</h2>
  <p class="hint">No Safari do iPhone, você pode confirmar com Face ID. Seu rosto não é enviado à ArtiSys. A senha administrativa continua disponível.</p>
  <div class="row">
    <label class="field">Nome da chave <input id="passkey-label" maxlength="64" placeholder="Meu iPhone"></label>
    <label class="field">Confirme a senha administrativa <input id="passkey-password" type="password" autocomplete="off"></label>
    <button id="passkey-add" type="button">Cadastrar chave</button>
  </div>
  <p id="passkey-status" role="status" aria-live="polite"></p>
  <ul id="passkey-list"></ul>
</section>`;
export const passkeyScript=String.raw`<script>
(() => {
  const get=id=>document.getElementById(id);
  if(!window.isSecureContext||!window.PublicKeyCredential||!navigator.credentials)return;
  const encode=buffer=>btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const decode=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
  async function call(action,data){
    const init=data===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)};
    const r=await fetch('/v1/admin/passkeys/'+action,{...init,credentials:'same-origin',cache:'no-store'});
    const out=r.status===204?{}:await r.json().catch(()=>({}));
    if(!r.ok)throw Error(out.error||'Chave indisponível no momento.');
    return out;
  }
  async function ceremony(register,options){
    const common={...options,challenge:decode(options.challenge)};
    const convert=items=>items?.map(x=>({...x,id:decode(x.id)}));
    const credential=register
      ? await navigator.credentials.create({publicKey:{...common,user:{...options.user,id:decode(options.user.id)},excludeCredentials:convert(options.excludeCredentials)}})
      : await navigator.credentials.get({publicKey:{...common,allowCredentials:convert(options.allowCredentials)}});
    if(!credential)throw Error('Nenhuma chave foi selecionada.');
    const {response}=credential;
    const payload={clientDataJSON:encode(response.clientDataJSON)};
    if(register){
      payload.attestationObject=encode(response.attestationObject);
      payload.transports=response.getTransports?.()||[];
    }else{
      payload.authenticatorData=encode(response.authenticatorData);
      payload.signature=encode(response.signature);
      payload.userHandle=response.userHandle?encode(response.userHandle):null;
    }
    return {id:credential.id,rawId:encode(credential.rawId),type:credential.type,response:payload,clientExtensionResults:credential.getClientExtensionResults()};
  }
  const message=e=>e.name==='NotAllowedError'||e.name==='AbortError'?'Chave cancelada ou não disponível. Você pode continuar usando a senha.':e.message;
  let login=get('passkey-login');
  if(login){
    login.hidden=false;
    login.onclick=async()=>{
      login.disabled=true;get('error').textContent='';
      try{
        const {id,options}=await call('login-options',{});
        const response=await ceremony(false,options);
        await call('login',{id,response});
        location.reload();
      }catch(e){get('error').textContent=message(e);}finally{login.disabled=false;}
    };
    return;
  }
  const settings=get('passkey-settings');
  if(!settings)return;
  settings.hidden=false;
  const status=get('passkey-status'), field=get('passkey-password'), list=get('passkey-list'), add=get('passkey-add');
  const takePassword=()=>{const value=field.value;field.value='';if(!value){field.focus();throw Error('Confirme a senha administrativa.');}return value;};
  async function refresh(){
    const {keys}=await call('list');
    list.replaceChildren();
    if(!keys.length){const empty=document.createElement('li');empty.textContent='Nenhuma chave cadastrada.';list.append(empty);}
    for(const key of keys){
      const item=document.createElement('li'),button=document.createElement('button');
      item.textContent=key.label+' · '+new Date(key.createdAt).toLocaleDateString('pt-BR')+' ';
      button.type='button';button.className='secondary';button.textContent='Remover';
      button.onclick=async()=>{
        if(!confirm('Remover esta chave e encerrar as sessões abertas por ela?'))return;
        button.disabled=true;status.textContent='';
        try{const result=await call('remove',{id:key.id,password:takePassword()});if(result.signedOut){location.reload();return;}status.textContent='Chave removida.';await refresh();}
        catch(e){status.textContent=message(e);}finally{button.disabled=false;}
      };
      item.append(button);list.append(item);
    }
  }
  add.onclick=async()=>{
    add.disabled=true;status.textContent='';
    try{
      const {id,options}=await call('register-options',{password:takePassword()});
      const response=await ceremony(true,options);
      await call('register',{id,response,label:get('passkey-label').value});
      get('passkey-label').value='';status.textContent='Chave cadastrada. Você já pode entrar com ela.';await refresh();
    }catch(e){status.textContent=message(e);}finally{add.disabled=false;}
  };
  refresh().catch(e=>{status.textContent=message(e);});
})();
</script>`;
