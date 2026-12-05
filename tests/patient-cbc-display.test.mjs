import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const read = p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const source = process.env.BIOCARE_APP_SOURCE ?? read('app.js');
const details = process.env.BIOCARE_DETAILS_SOURCE ?? read('catalog-details-ui.js');
const catalog = JSON.parse(gunzipSync(Buffer.from((process.env.BIOCARE_GZIP_CATALOG ?? read('catalog.js').match(/const b64="([^"]+)"/)[1]),'base64')));
const approved = catalog.tests.find(t=>t.code==='CBC');
const suppressed = catalog.tests.find(t=>t.code==='تعداد الدم الكامل (CBC)');
const other = { code:'CBC-X', name:'تحليل آخر (CBC)', category:'تحاليل الدم', official:false,price:66 };
const legacy = {type:'test',id:suppressed.code,name:suppressed.name,price:suppressed.price};

function boot(tests, cart=[]) {
  const values=new Map([['biocare_cart',JSON.stringify(cart)],['biocare_prod_cleanup_v7','1']]);
  const nodes = new Map();
  const el = ()=>({value:'',innerHTML:'',classList:{add(){},remove(){},toggle(){}},appendChild(){},remove(){},
    setAttribute(){},insertAdjacentHTML(_where,html){this.innerHTML+=html;}});
  const doc={ getElementById(id){if(!nodes.has(id))nodes.set(id,el());return nodes.get(id);},
    querySelectorAll:()=>[],createElement:()=>el(),body:el(),head:el() };
  const ctx = vm.createContext({document:doc,console,scrollTo(){},setTimeout(){},requestAnimationFrame(){},
    localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)},
    BIOCARE_CATALOG:{tests,packages:[],testCategories:['تحاليل الدم']},
    BIOCARE_MEDICAL_DETAILS:{test:()=>({}),package:()=>({})}});
  ctx.window=ctx;
  vm.runInContext(source,ctx);
  vm.runInContext(details,ctx);
  ctx.go('tests');
  doc.getElementById('testSearch').value='CBC';
  ctx.renderTestsList();
  return {ctx, tests, nodes, cart:()=>JSON.parse(values.get('biocare_cart'))};
}

test('approved catalog retains both original records; only known duplicate hidden',()=>{
  assert.equal(approved.official,true);
  assert.equal(approved.price,49);
  assert.equal(suppressed.official,false);
  assert.equal(suppressed.price,55);
  assert.equal(suppressed.priceSource,'أسعار تحاليل والباقات (1).xlsx');
  const t=boot([approved,suppressed,other]);
  const visible=t.nodes.get('testsList').innerHTML;
  assert.match(visible,/صورة الدم الكاملة/);
  assert.doesNotMatch(visible,/تعداد الدم الكامل/);
  assert.match(visible,/تحليل آخر/);
  assert.deepEqual(t.tests,[approved,suppressed,other]);
});

test('direct-add cannot silently replace exact duplicate or mutate restored cart',()=>{
  const previous=[legacy,{type:'package',id:'legacy-order-package',name:'باقة محفوظة',price:200}];
  const t=boot([approved,suppressed,other],previous);
  assert.deepEqual(t.cart(),previous);
  t.ctx.addTestByCode(encodeURIComponent(suppressed.code));
  assert.deepEqual(t.cart(),previous);
  t.ctx.addTestByCode(encodeURIComponent(approved.code));
  assert.deepEqual(t.cart(),[...previous,{type:'test',id:'CBC',name:approved.name,price:49}]);
  assert.deepEqual(t.tests,[approved,suppressed,other]);
});

test('legacy details remain readable without add button when guard applies',()=>{
  const t=boot([approved,suppressed]);
  t.ctx.showTestDetails(encodeURIComponent(suppressed.code));
  assert.match(t.nodes.get('modalBody').innerHTML,/تعداد الدم الكامل/);
  assert.doesNotMatch(t.nodes.get('modalBody').innerHTML,/أضف للحجز/);
  t.ctx.showTestDetails(encodeURIComponent(approved.code));
  assert.match(t.nodes.get('modalBody').innerHTML,/أضف للحجز/);
});

test('fail open when approved CBC missing, repriced or identity changes',()=>{
  for(const cases of [[suppressed],[{...approved,official:false},suppressed],[{...approved,price:50},suppressed],
    [approved,{...suppressed,price:54}],[approved,{...suppressed,priceSource:'different source'}],[approved,{...suppressed,name:'مختلف'}]]){
    const t=boot(cases);
    t.ctx.addTestByCode(encodeURIComponent(suppressed.code));
    assert.equal(t.cart()[0].id,suppressed.code);
    assert.equal(t.cart()[0].price,cases.at(-1).price);
  }
});

test('both app entry points and the PWA precache specify the corrected resources',()=>{
  const pages=process.env.BIOCARE_HTML_SOURCES ? JSON.parse(process.env.BIOCARE_HTML_SOURCES) : ['app.html','patient-app.html'].map(read);
  const sw=process.env.BIOCARE_SW_SOURCE ?? read('sw.js');
  for(const html of pages){
    assert.match(html,/app\.js\?v=13/);
    assert.match(html,/catalog-details-ui\.js\?v=6/);
  }
  assert.match(sw,/'app\.js': \['13'/);
  assert.match(sw,/'catalog-details-ui\.js': \['6'/);
});
