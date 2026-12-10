'use strict';

const { createHash }=require('node:crypto');
const { writeAudit }=require('../audit-log');
const { withTransaction }=require('../database/sqlite-database');
const { principalFromActor }=require('../auth/principal-resolver');
const sheets = require('./operational-spreadsheet');

function ensureImportTables(db){
 db.exec(`CREATE TABLE IF NOT EXISTS import_batches(
  id TEXT PRIMARY KEY,type TEXT NOT NULL,format TEXT NOT NULL,content_hash TEXT NOT NULL,collision_policy TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN('PREVIEWED','COMMITTED','FAILED')),rows_json TEXT NOT NULL,summary_json TEXT NOT NULL,
  created_at TEXT NOT NULL,committed_at TEXT,committed_by TEXT,
  UNIQUE(type,format,content_hash,collision_policy)
 );
 CREATE TABLE IF NOT EXISTS import_errors(
  id INTEGER PRIMARY KEY AUTOINCREMENT,batch_id TEXT NOT NULL,row_number INTEGER NOT NULL,message TEXT NOT NULL,row_json TEXT,
  FOREIGN KEY(batch_id) REFERENCES import_batches(id) ON DELETE CASCADE
 );
 CREATE INDEX IF NOT EXISTS idx_import_batches_status_created ON import_batches(status,created_at);
 CREATE INDEX IF NOT EXISTS idx_import_errors_batch ON import_errors(batch_id,row_number);`);
}

function sha256(value){return createHash('sha256').update(Buffer.from(String(value),'utf8')).digest('hex');}
function parseCsv(content) { return sheets.readSheet({content,format:'csv'}).rows; }
function parseNumber(value,field,{integer=false,min=0}={}){const text=String(value??'').trim().replace(',','.');const number=text===''?0:Number(text);if(!Number.isFinite(number)||(integer&&!Number.isInteger(number))||number<min)throw new Error(`${field} invalido.`);return number;}
function normalizeDigits(value){const text=String(value||'').replace(/\s+/g,'').trim();return text||null;}
function normalizeDoc(value){const text=String(value||'').replace(/\D+/g,'');return text||null;}
function upper(value,fallback=''){return String(value||fallback).trim().toUpperCase();}

function createImportService({db,catalog,inventory,authorization=null,now=()=>new Date().toISOString(),idFactory=p=>`${p}-${Date.now()}`}={}){
 if(!db||!catalog||!inventory)throw new TypeError('db, catalog and inventory are required.');ensureImportTables(db);
 const supported=new Set(['products','menu','categories','customers','suppliers','inventory']);
 const { present } = sheets;
 function lookup(table, row, keys) {
  const ids = new Set();
  if (present(row.id)) {
   const found = db.prepare('SELECT id FROM '+table+' WHERE id=?').get(row.id);
   if (!found) throw new Error('ID não encontrado. Apague o ID somente para criar um novo cadastro.');
   ids.add(found.id);
  }
  for (const key of keys) {
   if (!present(row[key])) continue;
   const found = db.prepare('SELECT id FROM '+table+' WHERE '+key+'=?').all(row[key]);
   if (found.length > 1) throw new Error('Identificador ambíguo: '+key);
   if (found[0]) ids.add(found[0].id);
  }
  if (ids.size > 1) throw new Error('Identificadores pertencem a registros diferentes.');
  return [...ids][0] || null;
 }
 function normalize(type,row){
  const data = {};
  if (present(row.id)) data.id = String(row.id).trim();
  if (present(row.name)) data.name = String(row.name).trim();
  if (['products','menu','inventory'].includes(type)) {
   if (present(row.sku)) data.sku = normalizeDigits(row.sku);
   if (present(row.barcode)) data.barcode = normalizeDigits(row.barcode);
   if (present(row.quantity)) {
    data.quantity = parseNumber(row.quantity,'Quantidade');
    if(data.quantity!==Number(data.quantity.toFixed(3))||!Number.isSafeInteger(Math.round(data.quantity*1000)))throw new Error('Quantidade deve ter até três casas decimais e estar dentro do limite.');
   }
   if (type !== 'inventory') {
    if (present(row.unit)) data.unit = upper(row.unit,'UN');
    for (const [cents,reais] of [['salePriceCents','salePrice'],['costCents','costPrice']]) {
     if (present(row[cents]) && present(row[reais])) throw new Error('Escolha apenas uma coluna de preço (reais ou centavos).');
     if (present(row[cents])) data[cents] = parseNumber(row[cents],cents,{integer:true});
     else if (present(row[reais])) data[cents] = sheets.money(row[reais],reais);
     if (data[cents] !== undefined && !Number.isSafeInteger(data[cents])) throw new Error('Preço fora do limite.');
    }
    if (present(row.minimumStock)) data.minimumStock = parseNumber(row.minimumStock,'Estoque mínimo');
    if (present(row.trackStock)) {
     const value=String(row.trackStock).trim().toLowerCase();
     if (!['true','false','1','0','sim','não','nao'].includes(value)) throw new Error('Controle de estoque inválido.');
     data.trackStock=['true','1','sim'].includes(value);
    }
    if (type === 'menu') {
     if (!data.name) throw new Error('Nome obrigatório no cardápio.');
     if (data.salePriceCents === undefined) throw new Error('Preço obrigatório no cardápio.');
     if (data.quantity === undefined) throw new Error('Quantidade obrigatória no cardápio.');
     if (data.trackStock === false) throw new Error('Cardápio exige controle de estoque.');
     data.trackStock = true;
     data.menuEnabled = true;
    }
    if (data.quantity !== undefined && data.trackStock === false) throw new Error('Quantidade exige controle de estoque.');
   } else if (data.quantity === undefined) throw new Error('Quantidade obrigatória.');
  }
  if (type==='customers'||type==='suppliers') {
   if (present(row.document)) data.document=normalizeDoc(row.document);
   if (present(row.phone)) data.phone=String(row.phone).trim();
   if (present(row.email)) data.email=String(row.email).trim();
  }
  return data;
 }
 function collision(type,data){
  if (['products','menu','inventory'].includes(type)) {
   const id=lookup('products',data,['sku','barcode']);
   if (id || type==='inventory' || data.sku || data.barcode || data.id || !data.name) return id;
   const found=db.prepare('SELECT id FROM products WHERE lower(name)=lower(?)').all(data.name);
   if(found.length>1)throw new Error('Nome ambíguo; use ID, SKU ou código de barras.');
   return found[0]?.id||null;
  }
  if(type==='categories') {
   const id=lookup('categories',data,[]);
   if(id||!data.name)return id;
   return db.prepare('SELECT id FROM categories WHERE lower(name)=lower(?)').get(data.name)?.id||null;
  }
  return lookup(type,data,['document']);
 }
 function record(type,id){
  if(!id)return null;
  if(['products','menu','inventory'].includes(type)){
   const product=catalog.getProduct(id);
   if(!product)return null;
   const {sku,barcode,name,categoryId,unit,salePriceCents,costCents,minimumStock,trackStock,usageType,menuEnabled,active}=product;
   return {id,sku,barcode,name,categoryId,unit,salePriceCents,costCents,minimumStock,trackStock,usageType,menuEnabled,active,quantity:inventory.getBalance(id)};
  }
  if(type==='customers')return catalog.getCustomer(id);
  return (type==='categories'?catalog.listCategories({includeInactive:true}):catalog.listSuppliers({includeInactive:true})).find(item=>item.id===id)||null;
 }
 function rowForPreview(type,item,policy){
  try{
   const data=normalize(type,item.row);
   const existingId=collision(type,data);
   const before=record(type,existingId);
   let action='CREATE';
   if(existingId){
    if(policy==='CREATE')throw new Error('Registro ja existe e politica CREATE nao permite colisao.');
    action=policy;
   }
   if(type==='inventory'&&!existingId)throw new Error('Produto do estoque nao encontrado.');
   if(type!=='inventory'&&!data.name&&!before?.name)throw new Error('Nome obrigatório.');
   if(type==='menu'&&before&&(!before.active||(before.usageType==='INGREDIENT'&&!catalog.getProduct(existingId)?.prepared)))throw new Error('Produto inativo ou insumo puro não pode ser publicado.');
   if(type==='products'&&data.quantity!==undefined&&(data.trackStock??before?.trackStock??true)===false)throw new Error('Quantidade exige controle de estoque.');
   return {rowNumber:item.rowNumber,data,existingId,action,valid:true,before};
  }catch(error){return{rowNumber:item.rowNumber,data:item.row,existingId:null,action:null,valid:false,error:error.message};}
 }
 function rejectDuplicates(rows,type){
  const seen=new Set();
  for(const row of rows){
   if(!row.valid)continue;
   const d=row.data;
   const keys=[row.existingId&&'id:'+row.existingId,d.sku&&'sku:'+d.sku,d.barcode&&'barcode:'+d.barcode,d.document&&'doc:'+d.document];
   if(type==='categories'||((type==='menu'||type==='products')&&!d.sku&&!d.barcode))keys.push(d.name&&'name:'+d.name.toLowerCase());
   if(keys.some(k=>k&&seen.has(k))){row.valid=false;row.error='Registro duplicado dentro da planilha.';row.action=null;}
   for(const key of keys)if(key)seen.add(key);
  }
 }
 function mapBatch(row){if(!row)return null;const storedRows=JSON.parse(row.rows_json);const rows=storedRows.map(item=>({...item.data,...item}));const errors=db.prepare('SELECT row_number AS rowNumber,message,row_json AS rowJson FROM import_errors WHERE batch_id=? ORDER BY row_number').all(row.id).map(e=>({rowNumber:e.rowNumber,message:e.message,row:e.rowJson?JSON.parse(e.rowJson):null}));return{batchId:row.id,type:row.type,format:row.format,contentHash:row.content_hash,collisionPolicy:row.collision_policy,status:row.status,rows,errors,summary:JSON.parse(row.summary_json),createdAt:row.created_at,committedAt:row.committed_at,committedBy:row.committed_by};}
 function getBatch(id){return mapBatch(db.prepare('SELECT * FROM import_batches WHERE id=?').get(String(id)));}
 function preview({type,format='csv',content,collisionPolicy='CREATE',sheetName,mapping}={}){
  const kind=String(type||'').toLowerCase();
  if(!supported.has(kind))throw new Error('Tipo de importacao invalido.');
  const fmt=String(format||'csv').toLowerCase(),policy=upper(collisionPolicy,'CREATE');
  if(!['CREATE','UPDATE','SKIP'].includes(policy))throw new Error('Politica de colisao invalida.');
  const raw=String(content??'');
  const parsed=sheets.readSheet({format:fmt,content:raw,sheetName});
  const resolved=sheets.resolveMapping(kind,parsed.headers,mapping);
  const hash=sha256(JSON.stringify([raw,parsed.selectedSheet,Object.entries(resolved).sort()]));
  // Preserve idempotency for previously imported canonical files without remapping.
  const automatic=sheets.resolveMapping(kind,parsed.headers);
  if(!sheetName&&JSON.stringify(Object.entries(automatic).sort())===JSON.stringify(Object.entries(resolved).sort())){
   const legacy=db.prepare('SELECT * FROM import_batches WHERE type=? AND format=? AND content_hash=? AND collision_policy=?').get(kind,fmt,sha256(raw),policy);
   if(legacy)return mapBatch(legacy);
  }
  const existing=db.prepare('SELECT * FROM import_batches WHERE type=? AND format=? AND content_hash=? AND collision_policy=?').get(kind,fmt,hash,policy);
  if(existing)return mapBatch(existing);
  if(!parsed.rows.length)throw new Error('Planilha sem linhas de dados.');
  const rows=sheets.mappedRows(parsed.rows,resolved).map(item=>rowForPreview(kind,item,policy));
  rejectDuplicates(rows,kind);
  const errors=rows.filter(r=>!r.valid).map(r=>({rowNumber:r.rowNumber,message:r.error,row:r.data}));
  const summary={total:rows.length,valid:rows.length-errors.length,invalid:errors.length,create:rows.filter(r=>r.valid&&r.action==='CREATE').length,update:rows.filter(r=>r.valid&&r.action==='UPDATE').length,skip:rows.filter(r=>r.valid&&r.action==='SKIP').length};
  const id=idFactory('import'),timestamp=now();
  withTransaction(db,()=>{
   db.prepare("INSERT INTO import_batches(id,type,format,content_hash,collision_policy,status,rows_json,summary_json,created_at) VALUES(?,?,?,?,?,'PREVIEWED',?,?,?)").run(id,kind,fmt,hash,policy,JSON.stringify(rows),JSON.stringify(summary),timestamp);
   const insert=db.prepare('INSERT INTO import_errors(batch_id,row_number,message,row_json) VALUES(?,?,?,?)');
   for(const e of errors)insert.run(id,e.rowNumber,e.message,JSON.stringify(e.row));
  });
  return getBatch(id);
 }
 function adjustQuantity(productId,quantity,batch,actor){
  if(quantity===undefined)return;
  const current=inventory.getBalance(productId);
  const delta=Number((quantity-current).toFixed(3));
  if(delta!==0)inventory.move({productId,type:current===0&&delta>0?'opening':(delta>0?'adjustment-in':'adjustment-out'),quantityDelta:delta,reason:'Importacao de estoque inicial',sourceType:'import',sourceId:batch.batchId},actor);
 }
 function applyRow(batch,row,actor){
  if(row.action==='SKIP')return;
  const kind=batch.type;
  const currentId=collision(kind,row.data);
  if(currentId!==row.existingId)throw new Error('Cadastro alterado após a prévia. Revise a planilha antes de importar.');
  const previous=record(kind,currentId);
  if(row.before!==undefined&&JSON.stringify(previous)!==JSON.stringify(row.before))throw new Error('Dados alterados após a prévia. Importação cancelada.');
  const data={...previous,...row.data,id:currentId||undefined};
  if(kind==='products'||kind==='menu'){
   const item=catalog.upsertProduct(data,actor);
   adjustQuantity(item.id,row.data.quantity,batch,actor);
  }else if(kind==='categories')catalog.upsertCategory(data,actor);
  else if(kind==='customers')catalog.upsertCustomer(data,actor);
  else if(kind==='suppliers')catalog.upsertSupplier(data,actor);
  else if(kind==='inventory')adjustQuantity(currentId,row.data.quantity,batch,actor);
 }
 function exportSheet({type,format='xlsx',template=false}={}){
  if(!supported.has(type))throw new Error('Tipo de planilha inválido.');
  const menuHeaders=['id','Nome (obrigatório)','Preço (R$) (obrigatório)','Quantidade (obrigatória)','sku','barcode'];
  const columns={
   products:['id','name','sku','barcode','unit','salePriceCents','costCents','minimumStock','trackStock','quantity'],
   menu:['id','name','salePrice','quantity','sku','barcode'],
   categories:['id','name'],customers:['id','name','document','phone','email'],
   suppliers:['id','name','document','phone','email'],inventory:['id','sku','barcode','quantity']
  }[type];
  let records=[];
  if(!template){
   if(['products','menu','inventory'].includes(type))records=catalog.listProducts().filter(p=>type!=='menu'||p.menuEnabled).map(p=>({...p,quantity:type==='products'&&!p.trackStock?'':inventory.getBalance(p.id),salePrice:p.salePriceCents/100}));
   else records=type==='categories'?catalog.listCategories():type==='customers'?catalog.listCustomers():catalog.listSuppliers();
  }
  if(records.length>10000)throw new Error('Exportação excede 10.000 linhas; não serão descartados registros.');
  return sheets.makeFile(type,type==='menu'?menuHeaders:columns,records.map(row=>columns.map(key=>row[key]??'')),format,template);
 }
 function commit(batchId,{actor={}}={}){
  const batch=getBatch(batchId);if(!batch)throw new Error('Lote de importacao nao encontrado.');if(batch.status==='COMMITTED')return batch;if(batch.status!=='PREVIEWED')throw new Error('Lote nao esta em preview.');if(batch.errors.length)throw new Error('Lote de importacao possui erros e nao pode ser confirmado.');if(authorization)authorization.require({principal:principalFromActor(actor),capability:'products.manage'});
  try{
   withTransaction(db,()=>{
    for(const row of batch.rows)applyRow(batch,row,actor);
    const timestamp=now();db.prepare("UPDATE import_batches SET status='COMMITTED',committed_at=?,committed_by=? WHERE id=? AND status='PREVIEWED'").run(timestamp,actor.userId||null,batch.batchId);
    writeAudit(db,{action:'import.commit',entity:'import',entityId:batch.batchId,actor,context:{type:batch.type,summary:batch.summary}},now);
   });
   return getBatch(batch.batchId);
  }catch(error){db.prepare("UPDATE import_batches SET status='FAILED' WHERE id=? AND status='PREVIEWED'").run(batch.batchId);throw error;}
 }
 return{preview,commit,getBatch,inspect:sheets.inspect,exportSheet};
}
module.exports={createImportService,parseCsv,ensureImportTables};
