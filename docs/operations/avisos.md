# Avisos da ArtiSys dentro dos sistemas

## Publicar

1. Entre na Central e abra **Avisos nos sistemas** (`/admin/avisos`).
2. Escolha oferta ou novidade, escreva o texto, marque os sistemas e salve o rascunho.
3. Clique em **Publicar**. Computadores abertos consultam a cada 6 horas; os demais, ao entrar no sistema.
4. **Pausar** retira o aviso nas próximas consultas.

Oferta exige data final. Um aviso já publicado não pode ser apagado, para preservar o resultado.

## O que sai do computador do cliente

- **Consulta:** o código do sistema, a versão e, na primeira consulta do dia, a marca `first=1`. A Central soma totais por sistema, versão e dia em `announcement_usage`, sem gravar IP, loja ou identificador. O resultado fica em **Versões em uso**, em `/admin/avisos`.
- **Contagem:** ação (viu, dispensou, teve interesse), sistema, versão e um recibo aleatório por aviso. Só é enviada se o cliente autorizou métricas em Privacidade e diagnóstico. Terminais de rede não enviam contagem.
- Nunca são enviados e-mail, licença, nome da loja, vendas ou identificador da instalação.

## Publicação do módulo

O Worker `pdv-artisys` é publicado automaticamente após o merge na `main`. As tabelas `announcements` e `announcement_receipts` são criadas no primeiro uso e não alteram as existentes; `0008_announcements.sql` e `0009_announcement_usage.sql` registram o mesmo esquema. O ícone só chega aos clientes na próxima release do PDV.

## Levar para outro sistema Electron

1. Copie `desktop/announcements-service.cjs`, `desktop/renderer/announcements-ui.js` e `announcements-ui.css`.
2. Em `createAnnouncementsService`, informe `product` (código da Central), `productName`, `version` e `statePath`.
3. Registre o IPC, exponha `announcements` no preload e ligue a interface aos eventos de login e de troca de tela do sistema.
4. O código do produto precisa constar em `ANNOUNCEMENT_PRODUCTS`.

`PDV_ANNOUNCEMENTS_ENDPOINT` troca o endereço em testes. Com `ARTISYS_QA=1` e sem essa variável, o módulo não acessa a internet.
