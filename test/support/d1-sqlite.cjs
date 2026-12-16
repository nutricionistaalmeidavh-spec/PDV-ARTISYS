'use strict';
// D1 mínimo sobre node:sqlite: os testes executam o SQL real do Worker.
const {DatabaseSync}=require('node:sqlite');
function createD1(){
  const db=new DatabaseSync(':memory:');
  const statement=(sql,args=[])=>({
    bind:(...values)=>statement(sql,values),
    async run(){const r=db.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}};},
    async all(){return {results:db.prepare(sql).all(...args)};},
    async first(){return db.prepare(sql).get(...args)||null;}
  });
  return {prepare:sql=>statement(sql),batch:async list=>{const out=[];for(const item of list)out.push(await item.run());return out;}};
}
module.exports={createD1};
