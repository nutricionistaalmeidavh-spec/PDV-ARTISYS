const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const STYLE=`
:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#10172f;background:#f4f6fa;--line:#dfe6f1;--blue:#0b6cff;--muted:#53627f}
*{box-sizing:border-box}body{margin:0}.wrap{max-width:1040px;margin:0 auto;padding:24px 16px 56px}
a{color:var(--blue)}h1{font-size:26px;margin:10px 0 4px}h2{font-size:18px;margin:0 0 14px}.sub,.hint{color:var(--muted)}.sub{margin:0 0 20px}.hint{font-size:13px;margin:4px 0 0}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start}.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:20px}
label,legend{font-weight:650;font-size:14px}.field{display:grid;gap:6px;margin-bottom:16px}fieldset{border:0;padding:0;margin:0 0 16px}legend{margin-bottom:8px;padding:0}
input[type=text],input[type=date],textarea{font:inherit;width:100%;border:1px solid #c5cfdf;border-radius:10px;padding:11px 12px;background:#fff;color:inherit}textarea{resize:vertical;min-height:92px}
.checks{display:flex;flex-wrap:wrap;gap:8px}.checks label,.inline{display:flex;align-items:center;gap:8px;min-height:44px;font-weight:500}.checks label{border:1px solid var(--line);border-radius:10px;padding:0 12px}
.checks label:has(input:checked){border-color:var(--blue);background:#eef5ff}.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
button{font:inherit;font-weight:700;min-height:44px;border-radius:10px;border:1px solid var(--blue);background:var(--blue);color:#fff;padding:0 16px;cursor:pointer}button.quiet{background:#fff;color:#10172f;border-color:#c5cfdf}button:disabled{opacity:.55;cursor:wait}
:focus-visible{outline:3px solid rgba(11,108,255,.4);outline-offset:2px}
.preview{background:#e9eef6;border-radius:12px;padding:16px}.pop{background:#fff;border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 32px rgba(33,56,94,.14);padding:16px;overflow-wrap:anywhere}.pop small{color:var(--muted);font-weight:650}.pop strong{display:block;margin:6px 0 4px}.pop p{margin:0;white-space:pre-wrap;font-size:14px;line-height:1.45}.pop div{display:flex;gap:8px;margin-top:14px}.pop span{border-radius:9px;padding:9px 12px;font-size:13px;font-weight:700;background:#eef2f7}.pop span.main{background:var(--blue);color:#fff}
.list{display:grid;gap:12px;margin-top:16px}.item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 20px}.item h3{margin:0;font-size:16px;overflow-wrap:anywhere}.item p{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere}.meta{font-size:13px;color:var(--muted)}
.nums{display:flex;gap:20px;text-align:right}.nums b{display:block;font-size:22px;font-variant-numeric:tabular-nums}.nums span{font-size:12px;color:var(--muted)}.acts{grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap}
.tag{display:inline-block;border-radius:6px;padding:3px 8px;font-size:12px;font-weight:700;background:#eef2f7;color:#334766;margin-bottom:6px}.tag.ACTIVE{background:#dff7ea;color:#0b6b41}.tag.DRAFT{background:#fff0db;color:#8a4600}
.use{margin-top:24px}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:10px 8px;border-bottom:1px solid var(--line);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}th:first-child,td:first-child,th:nth-child(2),td:nth-child(2){text-align:left}th{font-size:12px;color:var(--muted)}
#msg{min-height:22px;margin:12px 0 0;font-weight:600}#msg.bad{color:#b42318}#msg.ok{color:#0b6b41}
@media(max-width:820px){.grid,.two,.item{grid-template-columns:1fr}.nums{text-align:left}.card{padding:16px}}`;

const SCRIPT=`
const $=s=>document.querySelector(s),form=$('#form'),msg=$('#msg'),NAMES=JSON.parse($('#names').textContent);
const STATUS={DRAFT:'Rascunho',ACTIVE:'No ar',PAUSED:'Pausado',ENDED:'Encerrado'};
const say=(t,ok)=>{msg.textContent=t;msg.className=ok?'ok':'bad'};
async function api(path,options={}){
  const r=await fetch(path,{...options,credentials:'same-origin',headers:{'content-type':'application/json'}});
  if(r.status===401){location.href='/admin';throw Error('Sessão expirada.')}
  const j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'Não foi possível concluir.');return j;
}
const kind=()=>form.elements.kind.value;
function preview(){
  const offer=kind()==='OFFER';
  $('#offer-only').hidden=!offer;
  $('#p-kind').textContent=offer?'Oferta da ArtiSys':'Aviso da ArtiSys';
  $('#p-title').textContent=form.elements.title.value||'Título do aviso';
  $('#p-body').textContent=form.elements.body.value||'A mensagem aparece aqui.';
  $('#p-main').textContent=offer?'Tenho interesse':'Entendi';$('#p-later').hidden=!offer;
  $('#c-title').textContent=form.elements.title.value.length+' de 60';$('#c-body').textContent=form.elements.body.value.length+' de 280';
}
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n};
function act(label,quiet,run){const b=el('button',quiet?'quiet':'',label);b.type='button';b.onclick=async()=>{b.disabled=true;try{await run();await load()}catch(e){say(e.message)}finally{b.disabled=false}};return b}
async function load(){
  const list=$('#list');
  try{
    const {announcements}=await api('/v1/admin/announcements');
    list.replaceChildren(...announcements.map(x=>{
      const card=el('article','card item'),left=el('div'),nums=el('div','nums'),acts=el('div','acts');
      left.append(el('span','tag '+x.status,STATUS[x.status]),el('h3','',x.title),el('p','',x.body),
        el('div','meta',(x.kind==='OFFER'?'Oferta':'Aviso')+' · '+x.products.map(p=>NAMES[p]||p).join(', ')+(x.minVersion?' · a partir da '+x.minVersion:'')+(x.endsAt?' · até '+new Date(x.endsAt).toLocaleDateString('pt-BR',{timeZone:'America/Sao_Paulo'}):'')));
      for(const [n,t] of [[x.views,'viram'],[x.interested,'interessados']]){const d=el('div');d.append(el('b','',n),el('span','',t));nums.append(d)}
      const set=status=>()=>api('/v1/admin/announcements/'+x.id,{method:'PATCH',body:JSON.stringify({status})});
      if(x.status==='DRAFT'||x.status==='PAUSED')acts.append(act('Publicar',false,async()=>{if(confirm('Publicar para os clientes de: '+x.products.map(p=>NAMES[p]||p).join(', ')+'?')){await set('ACTIVE')();say('Aviso no ar.',true)}}));
      if(x.status==='ACTIVE')acts.append(act('Pausar',true,async()=>{await set('PAUSED')();say('Aviso pausado.',true)}));
      if(x.status==='DRAFT')acts.append(act('Apagar rascunho',true,async()=>{if(confirm('Apagar este rascunho?')){await api('/v1/admin/announcements/'+x.id,{method:'DELETE'});say('Rascunho apagado.',true)}}));
      card.append(left,nums,acts);return card;
    }));
    if(!announcements.length)list.append(el('p','hint','Nenhum aviso ainda. Crie o primeiro acima.'));
  }catch(e){list.replaceChildren(el('p','hint','Não foi possível carregar: '+e.message))}
}
const shortDay=day=>day.slice(8,10)+'/'+day.slice(5,7);
async function usage(){
  const box=$('#usage');
  try{
    const {today,versions}=await api('/v1/admin/announcements/usage');
    if(!versions.length)return box.replaceChildren(el('p','hint','Nenhuma consulta registrada ainda.'));
    const table=el('table'),head=el('tr'),body=el('tbody'),thead=el('thead');
    for(const t of ['Sistema','Versão','Hoje','Maior dia (7 dias)','Consultas (7 dias)','Última vez']){const th=el('th','',t);th.scope='col';head.append(th)}
    thead.append(head);
    body.append(...versions.map(x=>{const tr=el('tr');for(const t of [NAMES[x.product]||x.product,x.version,x.today||'–',x.bestDay||'–',x.queries,x.lastDay===today?'hoje':shortDay(x.lastDay)])tr.append(el('td','',t));return tr}));
    table.append(thead,body);box.replaceChildren(table);
  }catch(e){box.replaceChildren(el('p','hint','Não foi possível carregar: '+e.message))}
}
form.addEventListener('input',preview);
form.addEventListener('submit',async e=>{
  e.preventDefault();const b=$('#save');b.disabled=true;say('');
  try{
    const f=form.elements;
    await api('/v1/admin/announcements',{method:'POST',body:JSON.stringify({kind:kind(),title:f.title.value,body:f.body.value,whatsappText:f.whatsappText.value,
      products:[...form.querySelectorAll('[name=products]:checked')].map(x=>x.value),minVersion:f.minVersion.value,endsOn:f.endsOn.value,popup:f.popup.checked})});
    form.reset();preview();say('Rascunho salvo. Ele só aparece para os clientes depois de publicar.',true);await load();
  }catch(err){say(err.message)}finally{b.disabled=false}
});
preview();load();usage();`;

export function announcementsPage(products){
  const nonce=crypto.randomUUID();
  const checks=Object.entries(products).map(([id,name])=>`<label><input type="checkbox" name="products" value="${esc(id)}">${esc(name)}</label>`).join('');
  return new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Avisos | Central ArtiSys</title><style>${STYLE}</style></head><body><div class="wrap">
<a href="/admin">Voltar à Central</a><h1>Avisos nos sistemas</h1><p class="sub">Escreva uma vez e o aviso aparece dentro dos sistemas escolhidos, sem lançar versão nova.</p>
<div class="grid"><form id="form" class="card"><h2>Novo aviso</h2>
<fieldset><legend>Tipo</legend><div class="checks"><label><input type="radio" name="kind" value="OFFER" checked>Oferta</label><label><input type="radio" name="kind" value="INFO">Novidade ou dica</label></div><p class="hint">Oferta aparece só para quem administra o sistema. Novidade aparece para todos.</p></fieldset>
<div class="field"><label for="title">Título</label><input id="title" name="title" type="text" maxlength="60" required><span id="c-title" class="hint"></span></div>
<div class="field"><label for="body">Mensagem</label><textarea id="body" name="body" maxlength="280" required></textarea><span id="c-body" class="hint"></span></div>
<div id="offer-only" class="field"><label for="whatsappText">Mensagem que chega no seu WhatsApp (opcional)</label><input id="whatsappText" name="whatsappText" type="text" maxlength="300" placeholder="Olá! Vi o aviso no sistema e tenho interesse."></div>
<fieldset><legend>Sistemas</legend><div class="checks">${checks}</div><p class="hint">Só recebem os sistemas que já têm o módulo de avisos instalado.</p></fieldset>
<div class="two"><div class="field"><label for="endsOn">Mostrar até</label><input id="endsOn" name="endsOn" type="date"></div><div class="field"><label for="minVersion">A partir da versão (opcional)</label><input id="minVersion" name="minVersion" type="text" placeholder="2.0.14" inputmode="decimal"></div></div>
<label class="inline"><input name="popup" type="checkbox" checked>Abrir também como popup, uma única vez</label>
<button id="save" type="submit">Salvar rascunho</button><p id="msg" role="status"></p></form>
<aside class="card"><h2>Como o cliente vê</h2><div class="preview"><div class="pop"><small id="p-kind"></small><strong id="p-title"></strong><p id="p-body"></p><div><span id="p-main" class="main"></span><span id="p-later">Agora não</span></div></div></div></aside></div>
<div id="list" class="list" aria-live="polite"><p class="hint">Carregando avisos…</p></div>
<p class="hint">As contagens incluem só clientes que autorizaram métricas de uso, então o número real tende a ser maior. Quem toca em "Tenho interesse" chega direto no seu WhatsApp.</p>
<section class="card use"><h2>Versões em uso</h2><div id="usage" class="scroll" aria-live="polite"><p class="hint">Carregando versões…</p></div>
<p class="hint">"Hoje" e "Maior dia" contam computadores, uma vez por dia cada, sem identificar o cliente. Valem a partir do PDV ArtiSys 2.0.23, PDV Nexus 2.0.11, PDV Plus 0.6.10 e POSPDV 2.0.2. Antes delas só existe o total de consultas, em que um computador conta toda vez que abre o sistema. Versões sem avisos não aparecem.</p></section>
</div><script id="names" type="application/json" nonce="${nonce}">${JSON.stringify(products).replace(/</g,'\\u003c')}</script><script nonce="${nonce}">${SCRIPT}</script></body></html>`,{headers:{
    'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','referrer-policy':'same-origin',
    'content-security-policy':`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`
  }});
}
