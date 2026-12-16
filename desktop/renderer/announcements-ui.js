'use strict';

(() => {
  const bridge=window.artisysDesktop?.announcements;
  const lifecycle=window.PdvUiLifecycle;
  const controls=document.querySelector('#app-topbar .window-controls');
  if(!bridge||!lifecycle||!controls)return;

  const POPUP_DELAY_MS=2500;
  const REFRESH_MS=60*60*1000;
  let view={items:[],unread:0,popupId:null,offersEnabled:true};
  // O popup só pode abrir na tela inicial, antes de o operador entrar em qualquer rotina.
  let popupAllowed=true;
  let popupTimer=null;
  let popupItem=null;
  let userId='';

  const user=()=>window.PdvCurrentAccess||null;
  const manager=()=>Boolean(user()&&window.PdvAccessPolicy?.hasCapability(user(),'settings.manage'));
  function el(tag,className,text){
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(text!==undefined)node.textContent=text;
    return node;
  }
  function button(label,className,run){
    const node=el('button',className,label);node.type='button';
    node.addEventListener('click',run);
    return node;
  }

  const trigger=el('button','notice-trigger');
  trigger.type='button';trigger.hidden=true;
  trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-controls','notice-panel');
  trigger.innerHTML='<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1Z"/><path d="M7.5 9h9M7.5 12.5h6"/></svg>';
  const badge=el('span','notice-badge');badge.hidden=true;trigger.append(badge);
  controls.before(trigger);

  const panel=el('section','notice-panel');
  panel.id='notice-panel';panel.hidden=true;panel.tabIndex=-1;
  panel.setAttribute('role','dialog');panel.setAttribute('aria-label','Mensagens da ArtiSys');
  const popup=el('section','notice-popup');
  popup.hidden=true;popup.setAttribute('role','status');
  document.body.append(panel,popup);

  async function interest(item,source){
    source.disabled=true;
    try{apply(await bridge.interest(item.id,manager()));closePopup();}
    catch{window.PdvToast?.show?.('Não foi possível abrir o WhatsApp. Tente novamente.','error');}
    finally{source.disabled=false;}
  }
  function card(item){
    const node=el('article','notice-item');
    node.dataset.unread=String(!item.read);
    node.append(el('small','',item.kind==='OFFER'?'Oferta':'Novidade'),el('strong','',item.title),el('p','',item.body));
    if(item.kind==='OFFER'){
      const action=button('Tenho interesse','notice-primary',()=>interest(item,action));
      node.append(action);
    }
    return node;
  }
  function renderPanel(){
    const head=el('header','notice-head');
    const close=button('×','notice-close',()=>closePanel(true));close.setAttribute('aria-label','Fechar mensagens');
    head.append(el('h2','','Mensagens da ArtiSys'),close);
    const list=el('div','notice-list');
    if(view.items.length)list.append(...view.items.map(card));
    else list.append(el('p','notice-empty','Nenhuma mensagem agora.'));
    panel.replaceChildren(head,list);
    if(manager()){
      const label=el('label','notice-offers'),check=document.createElement('input');
      check.type='checkbox';check.checked=view.offersEnabled;
      check.addEventListener('change',async()=>{
        try{apply(await bridge.setOffers(check.checked,manager()));renderPanel();panel.querySelector('.notice-offers input')?.focus();}
        catch{check.checked=!check.checked;}
      });
      label.append(check,el('span','','Receber ofertas da ArtiSys'));
      panel.append(label);
    }
  }
  function apply(next){
    if(!next||!Array.isArray(next.items))return;
    view=next;
    badge.hidden=!view.unread;badge.textContent=view.unread>9?'9+':String(view.unread);
    trigger.setAttribute('aria-label',view.unread?`Mensagens da ArtiSys, ${view.unread} não ${view.unread===1?'lida':'lidas'}`:'Mensagens da ArtiSys');
    trigger.title='Mensagens da ArtiSys';
  }
  async function refresh(){
    if(!user())return;
    const id=userId;
    try{const next=await bridge.state(manager());if(id===userId)apply(next);}catch{/* sem internet, nada muda */}
  }

  async function openPanel(){
    closePopup();
    renderPanel();
    panel.hidden=false;trigger.setAttribute('aria-expanded','true');panel.focus();
    const unread=view.items.filter(item=>!item.read).map(item=>item.id);
    if(unread.length)try{apply(await bridge.read(unread,manager()));}catch{/* a leitura é marcada na próxima vez */}
  }
  function closePanel(returnFocus=false){
    if(panel.hidden)return;
    panel.hidden=true;trigger.setAttribute('aria-expanded','false');
    if(returnFocus)trigger.focus();
  }
  trigger.addEventListener('click',()=>{if(panel.hidden)void openPanel();else closePanel(true);});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!panel.hidden){event.stopPropagation();closePanel(true);}},true);
  document.addEventListener('pointerdown',event=>{if(!panel.hidden&&!panel.contains(event.target)&&!trigger.contains(event.target))closePanel();});

  function closePopup(){popup.hidden=true;popup.replaceChildren();popupItem=null;}
  const visible=selector=>[...document.querySelectorAll(selector)].some(node=>!node.hidden&&!node.classList.contains('hidden')&&node.getClientRects().length>0);
  const busy=()=>!panel.hidden||visible('#auth-overlay,#modal-root,.updater-toast,.updater-consent,[aria-modal="true"],.first-use-modal,.first-use-tour-panel');
  function showPopup(){
    popupTimer=null;
    const item=view.items.find(entry=>entry.id===view.popupId);
    if(!item||!user()||!popupAllowed||lifecycle.activeRoute!=='home'||busy())return;
    popupAllowed=false;popupItem=item;
    const actions=el('div','notice-actions');
    if(item.kind==='OFFER'){
      const yes=button('Tenho interesse','notice-primary',()=>interest(item,yes));
      actions.append(button('Agora não','notice-secondary',()=>void dismiss()),yes);
    }else actions.append(button('Entendi','notice-primary',()=>void dismiss()));
    popup.replaceChildren(el('small','',item.kind==='OFFER'?'Oferta da ArtiSys':'Novidade da ArtiSys'),el('strong','',item.title),el('p','',item.body),actions);
    // Não recebe foco: leitor de código de barras e teclado seguem na tela em uso.
    popup.hidden=false;
    void bridge.popupShown(item.id).catch(()=>{});
  }
  async function dismiss(){
    const item=popupItem;closePopup();
    if(item)try{apply(await bridge.dismiss(item.id,manager()));}catch{/* continua disponível no ícone */}
  }
  function schedulePopup(){
    clearTimeout(popupTimer);popupTimer=null;
    if(popupAllowed&&view.popupId&&lifecycle.activeRoute==='home')popupTimer=setTimeout(showPopup,POPUP_DELAY_MS);
  }

  async function userChanged(){
    const id=String(user()?.id||'');
    if(id===userId)return;
    userId=id;trigger.hidden=!id;
    closePanel();closePopup();
    view={items:[],unread:0,popupId:null,offersEnabled:true};apply(view);
    if(id){await refresh();schedulePopup();}
  }
  function routeChanged({route}){
    void userChanged();
    if(route==='home'){schedulePopup();return;}
    popupAllowed=false;clearTimeout(popupTimer);closePopup();closePanel();
  }
  lifecycle.on('user:changed',()=>void userChanged());
  lifecycle.on('route:mounted',routeChanged);
  lifecycle.on('auth:rendered',()=>void userChanged());
  if(user())void userChanged();
  setInterval(()=>void refresh(),REFRESH_MS);
})();
