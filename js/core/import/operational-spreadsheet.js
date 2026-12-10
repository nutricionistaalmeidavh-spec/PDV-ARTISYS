'use strict';

const MAX_ROWS = 10000;
const MAX_COLUMNS = 100;
const MAX_BYTES = 20 * 1024 * 1024;
const fields = {
  id: ['ID', 'Identificador'],
  name: ['Nome', 'Produto', 'Item', 'Descrição', 'Cliente', 'Fornecedor', 'Categoria'],
  sku: ['SKU', 'Código interno', 'Código'],
  barcode: ['Código de barras', 'codigoBarras', 'EAN', 'GTIN'],
  unit: ['Unidade', 'UN'],
  salePriceCents: ['precoVenda', 'Preço em centavos', 'Preço venda centavos'],
  salePrice: ['Preço', 'Preço de venda', 'Valor de venda', 'Valor', 'Preço (R$)'],
  costCents: ['custo', 'Custo em centavos'],
  costPrice: ['Preço de custo', 'Custo (R$)'],
  minimumStock: ['estoqueMinimo', 'Estoque mínimo'],
  quantity: ['Quantidade', 'Saldo', 'Estoque', 'Estoque inicial'],
  trackStock: ['Controlar estoque'],
  document: ['Documento', 'CPF', 'CNPJ'],
  phone: ['Telefone', 'Celular'],
  email: ['E-mail'],
};
const types = {
  products: ['id', 'name', 'sku', 'barcode', 'unit', 'salePriceCents', 'salePrice', 'costCents', 'costPrice', 'minimumStock', 'trackStock', 'quantity'],
  menu: ['id', 'name', 'sku', 'barcode', 'salePriceCents', 'salePrice', 'quantity', 'trackStock'],
  categories: ['id', 'name'],
  customers: ['id', 'name', 'document', 'phone', 'email'],
  suppliers: ['id', 'name', 'document', 'phone', 'email'],
  inventory: ['id', 'sku', 'barcode', 'quantity'],
};
const labels = {
  id: 'ID (não alterar)', name: 'Nome', sku: 'SKU', barcode: 'Código de barras',
  unit: 'Unidade', salePriceCents: 'Preço em centavos', salePrice: 'Preço em reais',
  costCents: 'Custo em centavos', costPrice: 'Custo em reais', minimumStock: 'Estoque mínimo',
  trackStock: 'Controlar estoque', quantity: 'Quantidade no estoque principal',
  document: 'CPF/CNPJ', phone: 'Telefone', email: 'E-mail',
};
const canonical = value => String(value ?? '').replace(/\s*\(obrigatóri[oa]\)\s*$/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const present = value => value !== undefined && value !== null && String(value).trim() !== '';
function schema(type) {
  if (!Object.hasOwn(types, type)) throw new Error('Tipo de importação inválido.');
  return types[type];
}

function csvMatrix(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!source.trim()) throw new Error('CSV vazio.');
  // Count delimiters outside quotes on the header only.
  let quoted = false;
  const counts = { ';': 0, ',': 0, '\t': 0 };
  for (const ch of source) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '\n') break;
    else if (!quoted && Object.hasOwn(counts, ch)) counts[ch]++;
  }
  const delimiter = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const rows = [];
  let row = [], cell = '', inQuotes = false, afterQuote = false;
  const pushCell = () => {
    row.push(cell);
    if (row.length > MAX_COLUMNS) throw new Error('Muitas colunas na planilha.');
    cell = '';
    afterQuote = false;
  };
  const pushRow = () => {
    pushCell();
    rows.push(row);
    if (rows.length > MAX_ROWS + 1) throw new Error('Limite de 10.000 linhas por lote.');
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { inQuotes = false; afterQuote = true; }
      else cell += ch;
    } else if (ch === delimiter) pushCell();
    else if (ch === '\n') pushRow();
    else if (ch === '"' && !cell && !afterQuote) inQuotes = true;
    else if (afterQuote && !/\s/.test(ch)) throw new Error('CSV com aspas inválidas.');
    else if (!afterQuote) cell += ch;
  }
  if (inQuotes) throw new Error('CSV com aspas não fechadas.');
  if (cell || row.length || afterQuote) pushRow();
  return rows;
}

function readSheet({ format = 'csv', content, sheetName } = {}) {
  const raw = String(content ?? '');
  if (Buffer.byteLength(raw) > MAX_BYTES * (format === 'xlsx' ? 1.34 : 1)) throw new Error('Arquivo excede 20 MB.');
  let matrix, sheets = [], selectedSheet = null;
  if (format === 'csv') matrix = csvMatrix(raw);
  else if (format === 'xlsx') {
    const XLSX = require('xlsx');
    const wb = XLSX.read(Buffer.from(raw, 'base64'), { type: 'buffer', sheetRows: MAX_ROWS + 2 });
    sheets = wb.SheetNames;
    selectedSheet = sheetName || sheets[0];
    if (!sheets.includes(selectedSheet)) throw new Error('Aba não encontrada.');
    const sheet = wb.Sheets[selectedSheet];
    if (!sheet || !sheet['!ref']) throw new Error('Aba vazia.');
    const range = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref']);
    if (range.e.r - range.s.r > MAX_ROWS || range.e.c - range.s.c + 1 > MAX_COLUMNS) throw new Error('Limite de 10.000 linhas e 100 colunas.');
    matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, blankrows: true });
  } else throw new Error('Formato de importação inválido.');
  const headers = (matrix[0] || []).map(value => String(value ?? '').replace(/^\uFEFF/, '').trim());
  if (!headers.length || headers.some(h => !h) || new Set(headers).size !== headers.length) throw new Error('Cabeçalhos vazios ou repetidos.');
  if (headers.length > MAX_COLUMNS || matrix.length > MAX_ROWS + 1) throw new Error('Planilha excede os limites.');
  const rows = matrix.slice(1).map((values, index) => {
    if (values.slice(headers.length).some(present)) throw new Error('Linha ' + (index + 2) + ' contém dados sem cabeçalho.');
    return { rowNumber: index + 2, row: Object.fromEntries(headers.map((header, i) => [header, String(values[i] ?? '').trim()])) };
  }).filter(item => Object.values(item.row).some(present));
  return { headers, rows, sheets, selectedSheet };
}

function suggestMapping(type, headers) {
  const result = {};
  const used = new Set();
  for (const field of schema(type)) {
    const candidates = [field, ...fields[field]].map(canonical);
    const match = headers.find(header => !used.has(header) && candidates.includes(canonical(header)));
    if (match !== undefined) { result[field] = match; used.add(match); }
  }
  return result;
}

function resolveMapping(type, headers, mapping) {
  if (mapping === undefined || mapping === null) return suggestMapping(type, headers);
  if (typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('Mapeamento inválido.');
  const result = {};
  const used = new Set();
  for (const [field, header] of Object.entries(mapping)) {
    if (!schema(type).includes(field)) throw new Error('Campo de mapeamento inválido: ' + field);
    if (!header) continue;
    if (!headers.includes(header) || used.has(header)) throw new Error('Coluna inválida ou repetida: ' + header);
    result[field] = header;
    used.add(header);
  }
  return result;
}
function mappedRows(rows, mapping) {
  return rows.map(item => ({
    rowNumber: item.rowNumber,
    row: Object.fromEntries(Object.entries(mapping).map(([field, header]) => [field, item.row[header]])),
  }));
}

function inspect(input) {
  const { headers, rows, sheets, selectedSheet } = readSheet(input);
  return {
    headers, sheets, selectedSheet, total: rows.length,
    mapping: suggestMapping(input.type, headers),
    fields: schema(input.type).map(key => ({ key, label: labels[key], required: input.type === 'menu' && ['name', 'quantity'].includes(key), priceChoice: input.type === 'menu' && ['salePrice', 'salePriceCents'].includes(key) })),
    // Full editable grid only for bounded files; large files retain original bytes.
    editable: rows.length <= 500 && rows.length * headers.length <= 10000,
    rows: rows.length <= 500 && rows.length * headers.length <= 10000 ? rows : rows.slice(0, 10),
  };
}

function money(value, field) {
  let text = String(value ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (text.includes(',')) {
    if (!/^\d+(?:\.\d{3})*,\d{1,2}$/.test(text)) throw new Error(field + ' inválido.');
    text = text.replace(/\./g, '').replace(',', '.');
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error(field + ' inválido.');
  const [whole, fraction = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error(field + ' inválido.');
  return cents;
}

function csvValue(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function makeFile(type, headers, rows, format = 'xlsx', template = false) {
  const filename = (template ? 'modelo-' : 'planilha-') + type + '.' + format;
  if (format === 'csv') return { filename, format, content: '\uFEFF' + [headers, ...rows].map(row => row.map(csvValue).join(';')).join('\r\n') };
  if (format !== 'xlsx') throw new Error('Formato de exportação inválido.');
  const XLSX = require('xlsx');
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = headers.map(() => ({ wch: 24 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Dados');
  return { filename, format, content: XLSX.write(wb, { type: 'base64', bookType: 'xlsx' }) };
}

module.exports = { schema, present, readSheet, resolveMapping, mappedRows, inspect, money, makeFile };
