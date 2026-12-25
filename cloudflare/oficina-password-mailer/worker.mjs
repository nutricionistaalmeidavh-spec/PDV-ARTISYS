// Public relay endpoint; no shared secret between the two Cloudflare accounts.
// Every send requires a short-lived HMAC ticket validated and atomically consumed by the licensing Worker.
const AUTH_URL='https://pdv-artisys.sistema-artisys.workers.dev/v1/password-recovery/relay-authorize';
const WELCOME_AUTH_URL='https://pdv-artisys.sistema-artisys.workers.dev/v1/license-welcome/relay-authorize';
const FROM='contato@artisys.dev';
const DOWNLOADS='https://pdv-artisys.sistema-artisys.workers.dev/download/';
// Produtos enviados pela liberação automática do Mercado Livre.
const AUTOMATIC={
  PDV:{route:'/welcome-pdv',name:'PDV ArtiSys',download:DOWNLOADS+'pdv'},
  OFICINA:{route:'/welcome-oficina',name:'ArtiSys Oficina',download:DOWNLOADS+'oficina'},
  WPPPROSPECTOR:{route:'/welcome-wppprospector',name:'ArtiSys CRM WhatsApp',download:DOWNLOADS+'wppprospector',
    steps:['1. Baixe e instale no computador da loja (Windows 10 ou 11).','2. Abra o WppProspector com internet e informe este mesmo e-mail e o código acima.','3. Conecte o WhatsApp da loja seguindo o primeiro acesso guiado. Contatos e conversas ficam no seu computador.','','A licença vale para até 3 computadores. Cada um guarda os próprios dados. Para ativar outro, responda a este e-mail.']},
  HOLERITE:{route:'/welcome-holerite',name:'ArtiSys Ponto e Holerite',download:DOWNLOADS+'holerite',
    steps:['1. Baixe e instale no computador onde a folha será feita (Windows 10 ou 11).','2. Abra o ArtiSys Holerites com internet e informe este mesmo e-mail e o código acima.','3. Cadastre a empresa e os funcionários. Os dados ficam só no seu computador.']},
  BARBEARIA:{route:'/welcome-barbearia',name:'Nexus Barber ArtiSys',download:DOWNLOADS+'barbearia',
    steps:['1. Baixe e instale no computador da barbearia (Windows 10 ou 11).','2. Abra o Nexus Barber e crie o usuário administrador e a senha. Eles ficam só no seu computador.','3. No menu, abra Sobre e licença e informe este mesmo e-mail e o código acima, com internet.','4. Cadastre serviços e barbeiros e comece a agendar.']},
  CLINICA:{route:'/welcome-clinica',name:'ArtiSys Clínica',download:DOWNLOADS+'clinica',
    steps:['1. Baixe e instale no computador principal da clínica (Windows 10 ou 11).','2. Abra o ArtiSys Clínica e crie o usuário administrador e a senha. Eles ficam só no seu computador.','3. Em Ajustes, abra Licença e versão e informe este mesmo e-mail e o código acima, com internet.','4. Cadastre os profissionais e comece pela agenda. Os outros computadores e celulares usam o sistema pelo Wi-Fi da clínica.']}
};
const defaultSteps=name=>[
  '1. Baixe e instale no computador principal.',
  '2. Abra o '+name+' com internet e informe este mesmo e-mail e o código acima.',
  '3. Crie o usuário administrador e a senha. Eles ficam só no seu computador.'
];
const brazilTime=value=>new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const automaticWelcome=({name,download,steps=defaultSteps(name)},{email,code,codeExpiresAt})=>[
  'Olá!','',
  'Obrigado por adquirir o '+name+'. Seu acesso está liberado.','',
  'E-mail vinculado: '+email,
  'Código de ativação: '+code,
  'Use o código até '+brazilTime(codeExpiresAt)+' (horário de Brasília).','',
  'INSTALADOR PARA WINDOWS (64 bits):',download,'',
  'COMO COMEÇAR',
  ...steps,'',
  'O código é de uso único e vale por 48 horas. Esse prazo é só para ativar, não é a validade da sua licença.',
  'Se o prazo passar, responda a este e-mail e enviamos outro código.','',
  'Guarde este e-mail e não compartilhe o código.','',
  'Equipe ArtiSys'
].join('\n');
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
export default {async fetch(request,env){
  const url=new URL(request.url);
  if(url.pathname==='/health'&&request.method==='GET')
    return json({ok:true,service:'oficina-password-mailer',emailReady:Boolean(env.EMAIL?.send)});
  if(url.pathname==='/financeiro-recovery'){
    if(request.method!=='POST'||!String(request.headers.get('content-type')||'').startsWith('application/json'))return json({error:'Invalid request'},405);
    let p;try{const raw=await request.text();if(raw.length>4096)throw Error('large');p=JSON.parse(raw);}catch{return json({error:'Invalid request'},400);}
    if(!p||typeof p.email!=='string'||p.email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)||!(/^[A-Za-z0-9_-]{4,100}$/).test(p.licenseId)||!(/^[a-f0-9]{64}$/).test(p.challenge)||!(/^[a-f0-9]{64}$/).test(p.ticket)||!(/^\d{6}$/).test(p.code))return json({error:'Invalid request'},400);
    if(!env.EMAIL?.send)return json({error:'Email unavailable'},503);
    try{
      const authorized=await fetch('https://pdv-artisys.sistema-artisys.workers.dev/v1/financeiro/password-recovery/relay-authorize',{method:'POST',redirect:'manual',headers:{'content-type':'application/json'},body:JSON.stringify(p),signal:AbortSignal.timeout(6500)});
      if(!authorized.ok||(await authorized.json())?.authorized!==true)return json({error:'Authorization rejected'},403);
      await env.EMAIL.send({from:FROM,to:p.email,subject:'ArtiSys Financeiro | Recuperação de senha',text:'Seu código para redefinir a senha do ArtiSys Financeiro é: '+p.code+'\n\nVálido por 15 minutos e para uso único. Se não solicitou, ignore este e-mail. Não compartilhe o código.\n\nEquipe ArtiSys'});
      return json({accepted:true},202);
    }catch{return json({error:'Email delivery unavailable'},503);}
  }
  if(url.pathname==='/nexus'){
    if(request.method!=='POST'||!String(request.headers.get('content-type')||'').startsWith('application/json'))return json({error:'Invalid request'},405);
    let p;try{const raw=await request.text();if(raw.length>4096)throw Error('large');p=JSON.parse(raw);}
    catch{return json({error:'Invalid payload'},400);}
    const {email,installationId,purpose,code,licenseId,expiresAt,issuedAt,signature}=p||{};
    if(!['verify','welcome'].includes(purpose)||typeof email!=='string'||email.length>254||
       !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof installationId!=='string'||
       !/^[a-zA-Z0-9._:-]{8,128}$/.test(installationId)||!Number.isFinite(Date.parse(issuedAt))||
       Math.abs(Date.now()-Date.parse(issuedAt))>65000||
       typeof signature!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(signature)||
       (purpose==='verify'&&!/^\d{6}$/.test(String(code||'')))||
       (purpose==='welcome'&&(typeof licenseId!=='string'||typeof expiresAt!=='string')))
       return json({error:'Invalid ticket'},400);
    if(!env.EMAIL?.send)return json({error:'Email unavailable'},503);
    try{
      const authorized=await fetch('https://pdv-artisys.sistema-artisys.workers.dev/v1/nexus/trial/relay-authorize',{
        method:'POST',redirect:'manual',headers:{'content-type':'application/json'},
        body:JSON.stringify(p),signal:AbortSignal.timeout(6500)
      });
      if(!authorized.ok||(await authorized.json())?.authorized!==true)return json({error:'Not authorized'},403);
      const subject=purpose==='verify'?'PDV Nexus 2.0 | Confirme seu e-mail':'Bem-vindo ao PDV Nexus 2.0 | Avaliação liberada';
      const body=purpose==='verify'?
        'Olá!\n\nSeu código de confirmação para iniciar a avaliação do PDV Nexus 2.0 é: '+code+
        '\n\nEle expira em 15 minutos. Se você não solicitou o cadastro, ignore esta mensagem.\n\nEquipe ArtiSys':
        'Olá!\n\nSeu acesso ao PDV Nexus 2.0 foi liberado por 3 dias (72 horas).\n'+
        'E-mail vinculado: '+email+'\nValidade: '+expiresAt+
        '\n\nEntre no aplicativo com a conta local do estabelecimento. Durante a avaliação, suas vendas ficam armazenadas localmente. '+
        'Quando a avaliação vencer, seus dados e backups serão preservados.\n\nPrecisa de suporte? Responda a este e-mail.\n\nEquipe ArtiSys';
      await env.EMAIL.send({from:FROM,to:email,subject,text:body});
      return json({accepted:true},202);
    }catch{return json({error:'Delivery unavailable'},503)}
  }
  if(['/welcome-frota','/welcome','/welcome-nutriway','/welcome-almoxarifado','/welcome-petshop','/welcome-pospdv','/welcome-marketpdv',...Object.values(AUTOMATIC).map(item=>item.route)].includes(url.pathname)){
    if(request.method!=='POST')return json({error:'Method not allowed'},405);
    if(!String(request.headers.get('content-type')||'').startsWith('application/json'))
      return json({error:'Invalid content type'},415);
    let payload;try{const raw=await request.text();if(raw.length>4096)throw Error('large');payload=JSON.parse(raw);}
    catch{return json({error:'Invalid request'},400);}
    const {email,licenseId,code,codeExpiresAt,issuedAt,signature}=payload||{};
    // Sem campo 'product' mantém a compatibilidade dos tickets existentes da Loja Roupas.
    const product=payload?.product==null?'LOJA_ROUPAS':String(payload.product);
    if(!['FROTA','LOJA_ROUPAS','NUTRIWAY','ALMOXARIFADO','PETSHOP','POSPDV','MARKETPDV',...Object.keys(AUTOMATIC)].includes(product))return json({error:'Unsupported product'},400);
    if(url.pathname!==(AUTOMATIC[product]?.route||{FROTA:'/welcome-frota',NUTRIWAY:'/welcome-nutriway',LOJA_ROUPAS:'/welcome',ALMOXARIFADO:'/welcome-almoxarifado',PETSHOP:'/welcome-petshop',POSPDV:'/welcome-pospdv',MARKETPDV:'/welcome-marketpdv'}[product]))return json({error:'Incorrect welcome route for product'},400);
    if(typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||
       typeof licenseId!=='string'||!/^[A-Za-z0-9_-]{3,128}$/.test(licenseId)||
       !/^[0-9]{6}$/.test(String(code||''))||!/^[a-f0-9]{64}$/i.test(String(signature||''))||
       typeof codeExpiresAt!=='string'||!Number.isFinite(Date.parse(codeExpiresAt))||
       typeof issuedAt!=='string'||Math.abs(Date.now()-Date.parse(issuedAt))>65000)
      return json({error:'Invalid welcome ticket'},400);
    if(!env.EMAIL?.send)return json({error:'Email delivery unavailable'},503);
    try{
      const check=await fetch(WELCOME_AUTH_URL,{method:'POST',redirect:'manual',
        headers:{'content-type':'application/json'},body:JSON.stringify(payload),
        signal:AbortSignal.timeout(6500)});
      if(!check.ok)return json({error:'Authorization rejected'},403);
      const authorization=await check.json();
      if(authorization?.authorized!==true||(product!=='LOJA_ROUPAS'&&authorization.product!==product)||
         (authorization.product&&authorization.product!==product))
        return json({error:'Authorization rejected'},403);
      if(product==='NUTRIWAY'&&!authorization.downloadCode)return json({error:'Download unavailable'},503);
      const subject=AUTOMATIC[product]?AUTOMATIC[product].name+' | Instalação e código de ativação':product==='FROTA'?'ArtiSys Frota | Ativação':product==='NUTRIWAY'?'NutriWay | Download, instalação e ativação':product==='MARKETPDV'?'MarketPDV | Instalação e ativação':product==='POSPDV'?'POSPDV ArtiSys | Instalação e ativação':product==='PETSHOP'?'PetShop ArtiSys | Instalação, licença e manual':product==='ALMOXARIFADO'
        ?'ArtiSys Almoxarifado | Instalação, licença e manual'
        :'Loja Roupas ArtiSys | Instalação, licença e manual';
      const text=AUTOMATIC[product]?automaticWelcome(AUTOMATIC[product],{email,code,codeExpiresAt}):product==='FROTA'?[
        'Olá! Sua licença do ArtiSys Frota está liberada.','',
        'Abra a edição comercial no computador principal, conecte-se à internet e informe os dados abaixo.',
        'E-mail: '+email,'Código de ativação: '+code,
        'O código é de uso único e vale por 48 horas, até '+codeExpiresAt+'. A validade da licença é independente.',
        'Depois da ativação, você pode trabalhar offline.','', 'Equipe ArtiSys'
      ].join('\n'):product==='NUTRIWAY'?[
'Olá! A ArtiSys liberou seu NutriWay.','',
'E-mail vinculado à licença: '+email,
'Código de download: '+authorization.downloadCode,
'Código de ativação de uso único: '+code,
'Validade dos códigos: '+codeExpiresAt+' (UTC).','','Manual de instalação para Windows 64 bits',
'1. Acesse https://pdv-artisys.sistema-artisys.workers.dev/download/nutriway',
'2. Informe o e-mail acima e cole o código de download. Clique em Baixar instalador.',
'3. Execute o instalador NutriWay e siga as instruções até Concluir.',
'4. Com internet, abra o NutriWay. Digite o mesmo e-mail e o código de ativação de seis dígitos.',
'5. Clique em Ativar NutriWay. Nas próximas aberturas o programa usará a licença salva, sem senha local.',
'6. Proteja a conta do Windows e configure cópias de segurança em Configurações. Não compartilhe os códigos.',
'','Se precisar de ajuda ou de um novo código, responda a este e-mail.','Equipe ArtiSys'
].join('\n'):product==='MARKETPDV'?'Olá!\n\nSeu MarketPDV está liberado.\nE-mail: '+email+'\nCódigo de ativação: '+code+'\nVálido até: '+codeExpiresAt+'\n\nInstalador Windows: https://pdv-artisys.sistema-artisys.workers.dev/download/marketpdv\n\nInstale o programa e crie o administrador local. Em Gestão > Licença, informe o e-mail e o código com conexão à internet. O código é de uso único. Não compartilhe.\nEquipe ArtiSys':product==='POSPDV'?'Olá!\n\nSeu POSPDV está liberado.\nE-mail: '+email+'\nCódigo: '+code+'\nVálido até: '+codeExpiresAt+'\n\nInstalador Windows: https://pdv-artisys.sistema-artisys.workers.dev/download/pospdv\n\nInstale, abra o sistema e informe o e-mail e código com internet. Crie o administrador local. Após a ativação, opere offline. Faça backups regulares.\n\nO código é de uso único. Não compartilhe.\nEquipe ArtiSys':product==='PETSHOP'?
        'Olá!\\n\\nObrigado por adquirir o PetShop ArtiSys. Seu acesso comercial está liberado.\\n\\n'+
        'E-mail vinculado: '+email+'\\nCódigo de ativação: '+code+'\\nCódigo válido até: '+codeExpiresAt+
        '\\n\\nDOWNLOAD DIRETO — Windows 10/11 64 bits:\\nhttps://pdv-artisys.sistema-artisys.workers.dev/download/petshop'+
        '\\n\\nMANUAL DE INSTALAÇÃO E USO (PDF):\\nhttps://pdv-artisys.sistema-artisys.workers.dev/manual/petshop.pdf'+
        '\\n\\n1. Baixe e instale no computador principal.\\n2. Abra o aplicativo e informe o e-mail e código acima com internet.\\n3. Cadastre a loja e crie seu usuário e senha local.\\n4. Consulte o manual para cadastrar tutores, pets, serviços, produtos e abrir o caixa.\\n5. Faça backups regulares. Após ativação, a operação é local e offline.'+
        '\\n\\nO código é de uso único e expira em 48 horas; a validade da licença é independente. O sistema não emite nota fiscal. Não compartilhe o código.\\n\\nSuporte: responda a este e-mail.\\n\\nEquipe ArtiSys':product==='ALMOXARIFADO'?
        'Olá!\n\nObrigado por adquirir o ArtiSys Almoxarifado. Seu acesso comercial está liberado.\n\n'+
        'E-mail vinculado: '+email+
        '\nCódigo de ativação: '+code+
        '\nCódigo válido até: '+codeExpiresAt+
        '\n\nDOWNLOAD DIRETO - Instalador Windows 64 bits:\nhttps://pdv-artisys.sistema-artisys.workers.dev/download/almoxarifado'+
        '\n\nMANUAL DE INSTRUÇÕES (PDF):\nhttps://pdv-artisys.sistema-artisys.workers.dev/manual/almoxarifado.pdf'+
        '\n\nPrimeiros passos:\n1. Baixe e instale no computador principal (Windows 10/11 x64).'+
        '\n2. Abra ArtiSys Almoxarifado e informe este e-mail e o código acima.'+
        '\n3. Crie a senha do administrador local (mínimo de 10 caracteres).'+
        '\n4. Cadastre os materiais e os depósitos, seguindo o manual.'+
        '\n5. Acesse pelo celular/tablet na mesma rede com o computador principal ligado.'+
        '\n\nO código é de uso único e expira em 48 horas. A validade da licença é independente da validade do código.'+
        '\nGuarde este e-mail. Não compartilhe o código de ativação. Os dados do estoque permanecem no computador principal.'+
        '\n\nSuporte: responda a este e-mail.\n\nEquipe ArtiSys'
        :'Olá!\n\nObrigado por adquirir a Loja de Roupas ArtiSys. Seu acesso comercial está liberado.\n\n'+
        'E-mail vinculado: '+email+
        '\nCódigo de ativação: '+code+
        '\nCódigo válido até: '+codeExpiresAt+
        '\n\nDOWNLOAD DIRETO - Instalador Windows 64 bits:\nhttps://pdv-artisys.sistema-artisys.workers.dev/download/loja-roupas'+
        '\n\nMANUAL DE INSTALAÇÃO E USO (PDF):\nhttps://pdv-artisys.sistema-artisys.workers.dev/manual/loja-roupas.pdf'+
        '\n\nPrimeiros passos:\n1. Baixe e instale no computador principal da loja (Windows 10/11 64 bits).'+
        '\n2. Abra "Loja de Roupas Comercial" e informe este e-mail e o código acima (precisa de internet só nesta etapa).'+
        '\n3. Cadastre o nome da loja, o usuário e a senha do administrador.'+
        '\n4. Siga o tour de primeiro acesso e o manual para cadastrar produtos e abrir o caixa.'+
        '\n5. Outros computadores da loja se conectam ao principal pela rede local, sem nova ativação.'+
        '\n\nImportante: o sistema não emite nota fiscal (NFC-e/NF-e); o comprovante é não fiscal.'+
        '\nO código é de uso único e expira em 48 horas. A validade da licença é independente da validade do código.'+
        '\nGuarde este e-mail e não compartilhe o código. Os dados da loja ficam no computador principal.'+
        '\n\nSuporte: responda a este e-mail.\n\nEquipe ArtiSys';
      await env.EMAIL.send({from:FROM,to:email,subject,text});
      return json({accepted:true},202);
    }catch{return json({error:'Email delivery failed'},503);}
  }
  if(url.pathname!=='/send'||request.method!=='POST')return json({error:'Not found'},404);
  if(!String(request.headers.get('content-type')||'').startsWith('application/json'))
    return json({error:'Invalid content type'},415);
  if(Number(request.headers.get('content-length')||0)>4096)
    return json({error:'Request too large'},413);
  let payload;
  try{const raw=await request.text();if(raw.length>4096)throw Error('large');payload=JSON.parse(raw)}
  catch{return json({error:'Invalid request'},400)}
  const {email,installationId,code,issuedAt,signature}=payload||{};
  if(typeof email!=='string'||email.length>254||!(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))||
     typeof installationId!=='string'||!/^[A-Za-z0-9._:-]{8,128}$/.test(installationId)||
     !/^[0-9]{6}$/.test(String(code||''))||!/^[a-f0-9]{64}$/i.test(String(signature||''))||
     typeof issuedAt!=='string'||Math.abs(Date.now()-Date.parse(issuedAt))>65000)
    return json({error:'Invalid request'},400);
  if(!env.EMAIL?.send)return json({error:'Email delivery unavailable'},503);
  try{
    const check=await fetch(AUTH_URL,{method:'POST',redirect:'manual',headers:{'content-type':'application/json'},
      body:JSON.stringify({email,installationId,code,issuedAt,signature}),signal:AbortSignal.timeout(6500)});
    if(!check.ok)return json({error:'Authorization rejected'},403);
    const verdict=await check.json();
    if(verdict.authorized!==true)return json({error:'Authorization rejected'},403);
    const name=verdict.product==='MARKETPDV'?'MarketPDV':verdict.product==='POSPDV'?'POSPDV ArtiSys':'ArtiSys Oficina';
    const body=name+' - recuperacao de senha.\n\nSeu codigo: '+code+
      '\nValido por 48 horas e para uso unico.\n\nSe nao solicitou, ignore este e-mail. Nao compartilhe o codigo.';
    await env.EMAIL.send({from:FROM,to:email,subject:name+' | Codigo de recuperacao',text:body});
    return json({accepted:true},202);
  }catch{return json({error:'Email delivery failed'},503)}
}};