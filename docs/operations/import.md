# Importação e migração

O ArtiSys PDV 1.0 aceita **CSV UTF-8** e **XLSX** para implantação inicial sem expor filesystem genérico ao renderer.

## Fluxo obrigatório

1. Em **Configurações > Importação**, selecione o tipo: produtos, categorias, clientes, fornecedores ou estoque inicial.
2. Escolha o arquivo pelo seletor restrito.
3. Defina a política de colisão `CREATE`, `UPDATE` ou `SKIP`.
4. Execute **Pré-visualizar**.
5. Revise contagem e erros por linha. Um lote inválido não é aplicado parcialmente.
6. Somente depois execute **Confirmar importação**.

SKU, código de barras e documentos são normalizados. O hash do conteúdo e o batch id impedem duplicação ao repetir o mesmo lote. Estoque inicial é aplicado pelo serviço de inventário como movimento de abertura/ajuste, nunca por alteração direta do saldo.

Antes de uma migração extensa, crie e valide um backup manual.

## Planilhas operacionais

Em Configurações > Importação assistida, escolha Produtos, Cardápio, Categorias, Clientes, Fornecedores ou Estoque inicial.

- Baixe o modelo Excel ou exporte os dados atuais em Excel/CSV.
- Selecione a aba e confirme o mapeamento de colunas. A detecção usa nomes conhecidos; formatos de preço em reais e centavos são distintos.
- No cardápio, **Nome, Preço e Quantidade** são obrigatórios. Quantidade zero é válida e negativa não é permitida. O controle de estoque fica ativo. A quantidade representa o saldo do estoque principal, não um acréscimo.
- Use "Editar planilha atual" para editar até 500 linhas e 10.000 células dentro do sistema; lotes maiores permanecem importáveis pelo arquivo, com limite de 10.000 linhas.
- Para atualizar, preserve o ID exportado ou use SKU/código de barras. Campos vazios em produtos não substituem dados existentes. Identificadores conflitantes e duplicidades internas são rejeitados.
- Revise as contagens e erros; exporte o CSV de erros quando necessário. Nenhuma linha é aplicada antes da confirmação.
- Alterações concorrentes após a prévia abortam a transação. Movimentos de estoque e alterações de cadastro são auditados.
- O recurso usa o servidor local existente e a biblioteca XLSX já instalada; não depende de serviços pagos.

Não existe reversão automática de lotes confirmados. Antes de importações extensas, mantenha backup validado.
