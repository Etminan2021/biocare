import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source=await readFile(process.env.BIOCARE_ORDER_TEST_SOURCE||new URL('../biocare-cloud.js',import.meta.url),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const row=(number,status='received')=>({order_number:number,status,service_type:'lab',updated_at:'2026-12-04T12:00:00Z'});
function start(){
 let el,epoch=1,interval,updates=0,content='',busy=false,reads=[],checkedIntervals=[];
 const db={from(name){
  assert.equal(name,'care_orders');const chain={};
  for(const k of ['select','order','limit'])chain[k]=()=>chain;
  chain.eq=(key,id)=>{assert.deepEqual([key,id],['patient_id','qa-owner']);return chain};
  chain.then=(resolve,reject)=>new Promise(done=>reads.push(done)).then(resolve,reject);return chain;
 }};
 const ctx={window:{BIOCARE_PRIVATE_RESULTS_ONLY:true},initAuth:async()=>{},supabaseClient:db,authUser:{id:'qa-owner'},
  patientIdentity:()=>({id:'qa-owner',epoch}),stillPatient:x=>x?.id==='qa-owner'&&x?.epoch===epoch,
  booking:()=>'',home:()=>'',document:{getElementById:id=>id==='bcCloudOrders'?el:null},
  openModal:()=>{if(el)el.isConnected=false;el={isConnected:true,querySelector:()=>busy?{}:null,set innerHTML(s){updates++;content=s}}},
  setInterval:(fn,ms)=>{assert.equal(ms,10000);interval=fn;return 5},clearInterval:id=>checkedIntervals.push(id),
 };
 runInNewContext(source,ctx);
 return {reads,checkedIntervals,open:ctx.window.biocareMyOrders,poll:()=>interval(),sameAccountNewSession:()=>epoch++,close:()=>el.isConnected=false,
  busy:v=>busy=v, get content(){return content},get updates(){return updates}};
}
async function open(t,data){
 const p=t.open();await flush();t.reads.at(-1)({data});await p;
}
async function poll(t,payload){
 const p=t.poll();await flush();t.reads.at(-1)(payload);await p;
}
test('open orders lists newly imported booking, result and eventual removal without reopening',async()=>{
 const t=start();await open(t,[]);assert.match(t.content,/لا توجد طلبات/);
 await poll(t,{data:[row('QA-NEW')]});assert.match(t.content,/QA-NEW/);assert.doesNotMatch(t.content,/bc-private-report/);
 await poll(t,{data:[row('QA-NEW','ready')]});assert.match(t.content,/bc-private-report/);
 await poll(t,{data:[row('QA-NEW','cancelled')]});assert.doesNotMatch(t.content,/bc-private-report/);
 await poll(t,{data:[]});assert.doesNotMatch(t.content,/QA-NEW/);
});
test('polling does not overlap or discard controls during a report action or query failure',async()=>{
 const t=start();await open(t,[row('QA-1','ready')]);
 const p=t.poll();await flush();await t.poll();assert.equal(t.reads.length,2);
 t.reads.at(-1)({data:[row('QA-1','ready')]});await p;
 assert.equal(t.updates,1);
 await poll(t,{error:{message:'retry later'}});assert.equal(t.updates,1);
 t.busy(true);await poll(t,{data:[row('QA-2')]});assert.equal(t.updates,1);
 t.busy(false);await poll(t,{data:[row('QA-2')]});assert.equal(t.updates,2);
});
test('closed order list and changed session ignore queued updates',async()=>{
 for(const expire of ['close','sameAccountNewSession']){
  const t=start();await open(t,[row('QA-A')]);const p=t.poll();await flush();t[expire]();
  t.reads.at(-1)({data:[row('QA-STALE')]});await p;assert.doesNotMatch(t.content,/QA-STALE/);
  await t.poll();assert.deepEqual(t.checkedIntervals,[5]);assert.equal(t.reads.length,2);
 }
});
