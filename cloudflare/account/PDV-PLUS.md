# Cadastro gratuito por e-mail no PDV Plus

Esta mudança pertence à Central do Oficina, mas usa produto independente `PDV_PLUS`.
Criar a conta significa confirmar um código por e-mail, sem pagamento, aprovação manual ou senha nova. O login local do PDV continua separado. Só e-mail verificado vira conta/licença; um e-mail já conhecido é reutilizado sem alterar as demais licenças.

## Implantação em ordem
1. Aplicar somente a migração aditiva `0006_pdv_plus_registration.sql` no D1 `artisys` da conta correta.
2. Publicar a Central e o relay já existente. Configurar `PDV_PLUS_REGISTRATION_ENABLED=true` somente depois de validar a migração. Reusar `NEXUS_TRIAL_PEPPER` e `NEXUS_LICENSE_SIGNING_JWK` existentes; não expor os valores. Comparar a chave pública da Central com a fixada no aplicativo.
3. Em ambiente de homologação, receber o código em e-mail de QA, testar código errado e reenvio, liberar/reabrir offline e registrar nova abertura online sem alterar o comprovante local. Conferir regressão do Oficina e do Nexus, e os estados no painel.
4. Somente após validar o instalador sobre uma instalação existente com dados sintéticos, publicar a versão do PDV Plus. Deixar aviso claro de que a primeira ativação de cada terminal exige internet. Autorizar a promoção com `PDV_PLUS_ALLOW_EMAIL_GATE_RELEASE=true` nas variáveis do repositório do desktop; o workflow verifica também a prontidão da Central.
5. Plano de contingência: se houver incidente no cadastro, interromper promoção e remover o feed da versão afetada, preservar o perfil SQLite e usar o último instalador homologado para recuperação operacional. Não apagar banco, perfil ou registros da Central.

## Dados operacionais
A seção PDV Plus da Central mostra até 200 instalações vistas nos últimos 30 dias, com ID aleatório, versão, último contato e status verificado pela relação entre instalação e licença. Terminal sem internet não aparece até abrir com conexão à Central. A consulta de abertura é informativa e ocorre em segundo plano; nunca revoga o comprovante local nem bloqueia um caixa já confirmado. O estado exibido pela Central não equivale a prova de pirataria.

Não se registra IP bruto, nome do computador, endereço LAN, MAC, número de série, dados de venda, inventário ou credenciais. IP visto pela borda só gera uma chave de limitação HMAC por hora. Eventos são atualizados por instalação (sem histórico de cada abertura). As requisições de cadastro limpam eventos com mais de 30 dias, desafios expirados e contadores com mais de 24h; configurar uma limpeza agendada na Central antes do uso geral se for necessário garantir essas janelas sem tráfego de cadastros. Licenças verificadas seguem a política de retenção da Central.
