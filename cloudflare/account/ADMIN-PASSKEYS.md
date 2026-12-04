# Chaves de acesso do painel administrativo

Afeta somente o login web da Central (`/admin`). Não altera o PDV Plus, a ativação de clientes, produtos ou outros fluxos de senha.

1. Aplicar a migração aditiva `0007_admin_passkeys.sql` no D1 da Central, depois da criação de `admin_sessions`.
2. Publicar o Worker com o bundle das dependências. Definir `ADMIN_PASSKEY_ORIGIN` com a origem HTTPS exata do painel (sem barra ou caminho) somente após validar o deploy e a senha de reserva. O cadastro e acesso por chave estão desligados quando essa variável não está definida.
3. No Safari do iPhone, entrar uma vez com a credencial administrativa. Em **Chaves de acesso da Central**, digitar a credencial de novo para autorizar o cadastro e confirmar a criação da chave no dispositivo. Sair e entrar com **Entrar com chave de acesso / Face ID**.
4. No painel, é possível remover uma chave com a senha administrativa. A remoção encerra as sessões abertas com aquela chave. Alterações da credencial administrativa, da origem ou do segredo existente que vincula as chaves exigem novo cadastro. Para contingência, desabilitar a variável e continuar pelo acesso com senha.

O Worker recebe só a chave pública e comprovantes WebAuthn, não recebe biometria, Apple ID ou senha iCloud. Exige presença/verificação do usuário pelo dispositivo; o iPhone pode usar Face ID, Touch ID ou o código local conforme a configuração. Nenhuma chave pode ser cadastrada por clientes ou por sessão administrativa sem a credencial de cadastro.

## Validação isolada
Com Node 22+, OpenSSL e Chromium instalado pelo Playwright: `npm run qa:central:passkeys`. O teste usa banco em memória, HTTPS local e um autenticador virtual; não substitui a confirmação manual no Safari do iPhone.
