'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { openDatabase } = require('../js/core/database/sqlite-database');
const { runMigrations } = require('../js/core/database/migrations');
const { createCatalogService } = require('../js/domains/catalog/catalog-service');
const { createInventoryService } = require('../js/domains/inventory/inventory-service');
const { createImportService } = require('../js/core/import/import-service');

function fixture(fn) {
  const db = openDatabase(':memory:');
  let seq = 0;
  const now = () => new Date(1796900000000 + seq++ * 1000).toISOString();
  const idFactory = (prefix) => prefix + '-' + ++seq;
  try {
    runMigrations(db, now);
    const catalog = createCatalogService({ db, now, idFactory });
    const inventory = createInventoryService({ db, now, idFactory });
    const imports = createImportService({ db, catalog, inventory, now, idFactory });
    fn({ catalog, inventory, imports });
  } finally {
    db.close();
  }
}
const actor = { userId: 'admin', profileId: 'profile-administrator' };

test('cardápio exige nome, preço e quantidade sem exigir SKU', () => fixture(({ imports, catalog }) => {
  const p = imports.preview({ type: 'menu', content: 'Nome;Preço;Quantidade\nCafé;12,50;0\n' });
  assert.equal(p.summary.valid, 1);
  imports.commit(p.batchId, { actor });
  const [product] = catalog.listProducts();
  assert.equal(product.salePriceCents, 1250);
  assert.equal(product.menuEnabled, true);
  assert.equal(product.trackStock, true);
}));

test('mapeamento explícito e escolha de aba preservam a identidade do lote', () => fixture(({ imports }) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['X'], ['ignored']]), 'Notas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item especial', 'Valor', 'Saldo'], ['Suco', 3.5, 2]]), 'Dados');
  const content = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
  const info = imports.inspect({ type: 'menu', format: 'xlsx', content, sheetName: 'Dados' });
  assert.deepEqual(info.headers, ['Item especial', 'Valor', 'Saldo']);
  const input = { type: 'menu', format: 'xlsx', content, sheetName: 'Dados' };
  const p = imports.preview({ ...input, mapping: { name: 'Item especial', salePrice: 'Valor', quantity: 'Saldo' } });
  assert.equal(p.rows[0].salePriceCents, 350);
  const wrong = imports.preview({ ...input, mapping: { name: 'Valor', salePrice: 'Item especial', quantity: 'Saldo' } });
  assert.notEqual(p.batchId, wrong.batchId);
  assert.equal(wrong.summary.invalid, 1);
}));

test('atualizar só preço mantém categoria, custo, estoque e código existentes', () => fixture(({ imports, catalog, inventory }) => {
  catalog.upsertCategory({ id: 'c', name: 'Bebidas' });
  catalog.upsertProduct({ id: 'p', name: 'Café', sku: '001', barcode: '789', categoryId: 'c', salePriceCents: 100, costCents: 50, trackStock: true, minimumStock: 2 });
  const p = imports.preview({ type: 'products', collisionPolicy: 'UPDATE', content: 'id;name;salePriceCents\np;Café;250\n' });
  imports.commit(p.batchId, { actor });
  const item = catalog.getProduct('p');
  assert.equal(item.salePriceCents, 250);
  assert.equal(item.categoryId, 'c');
  assert.equal(item.sku, '001');
  assert.equal(item.barcode, '789');
  assert.equal(item.costCents, 50);
  assert.equal(item.minimumStock, 2);
  assert.equal(inventory.getBalance('p'), 0);
}));

test('quantidade obrigatória gera movimento e duplicatas internas impedem gravação', () => fixture(({ imports, catalog, inventory }) => {
  const bad = imports.preview({ type: 'menu', content: 'Nome;Preço;Quantidade\nCafé;2;5\nCafé;3;6\n' });
  assert.ok(bad.summary.invalid > 0);
  assert.throws(() => imports.commit(bad.batchId, { actor }));
  assert.equal(catalog.listProducts().length, 0);
  const good = imports.preview({ type: 'menu', content: 'Nome;Preço;Quantidade\nCafé;2;5\n' });
  imports.commit(good.batchId, { actor });
  assert.equal(inventory.getBalance(catalog.listProducts()[0].id), 5);
}));

test('modelo e exportação XLSX são reimportáveis sem perder código ou precisão', () => fixture(({ imports, catalog }) => {
  catalog.upsertProduct({ id: 'p', name: 'Café', sku: '0001', salePriceCents: 1234 });
  const file = imports.exportSheet({ type: 'products' });
  const wb = XLSX.read(file.content, { type: 'base64' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
  assert.equal(rows[0].sku, '0001');
  assert.equal(rows[0].salePriceCents, 1234);
  const preview = imports.preview({ type: 'products', format: 'xlsx', content: file.content, collisionPolicy: 'UPDATE' });
  assert.equal(preview.summary.update, 1);
  const template = imports.exportSheet({ type: 'menu', template: true });
  assert.ok(template.content);
}));

test('preço ausente no cardápio não é aceito como zero implícito', () => fixture(({ imports }) => {
  const p = imports.preview({ type: 'menu', content: 'Nome;Preço;Quantidade\nCafé;;2\n' });
  assert.equal(p.summary.invalid, 1);
}));

test('cardápio rejeita quantidade ausente, negativa ou controle de estoque desativado', () => fixture(({ imports }) => {
  for (const content of ['Nome;Preço\nCafé;2\n', 'Nome;Preço;Quantidade\nCafé;2;-1\n', 'Nome;Preço;Quantidade;trackStock\nCafé;2;1;false\n']) {
    assert.equal(imports.preview({ type: 'menu', content }).summary.invalid, 1);
  }
}));
