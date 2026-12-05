const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const {runInNewContext}=require('node:vm');
const src=readFileSync(new URL('file://'+__dirname+'/../supabase/functions/paytabs-payment-status/index.ts'),'utf8').replace(/^import .*;\s*$/gm,'');
const prod='https://jlibhpavbqfeegsehekm.supabase.co', qa='https://qbxmiysakxdveseohinj.supabase.co', root='https://biocaredx.com', old='https://etminan2021.github.io', qroot='https://biocare-lis-qa-acceptance.wild-butterfly-9d21.workers.dev';
function setup(database,mode){
 let handler,reads=0,queries=[];
 const env={SUPABASE_URL:database,PAYTABS_MODE:mode,SUPABASE_SERVICE_ROLE_KEY:'synthetic-fake'};
 runInNewContext(stripTypeScriptTypes(src),{Response,Request,Deno:{env:{get:k=>env[k]},serve:x=>{handler=x}},
  createClient:()=>({auth:{getUser:async token=>({data:{user:{id:token}}})},from(name){reads++;const row={};return {
   select(){return this},eq(k,v){row[k]=v;return this},order(){return this},limit(){return this},
   async maybeSingle(){queries.push([name,row]);return name==='care_orders'?{data:row.patient_id==='owner'?{id:'ORDER1'}:null}:{data:{status:'paid',amount:49,currency:'SAR'}};}
  }}})
 });
 const request=(origin,method='OPTIONS',token)=>handler(new Request('https://fake.invalid',{method,headers:{origin,...(token?{authorization:'Bearer '+token}:{})},...(method==='POST'?{body:'{"order_number":"BIO-ABCD01234567"}'}:{})}));
 return {request,queries,reads:()=>reads};
}
test('payment status has exact environment-specific origins',async()=>{
 const p=setup(prod,'live'), q=setup(qa,'test');
 for(const origin of [root,old]){const r=await p.request(origin);assert.equal(r.status,204);assert.equal(r.headers.get('access-control-allow-origin'),origin);}
 for(const denied of ['https://biocaredx.com.evil.invalid',qroot])assert.equal((await p.request(denied)).status,403);
 assert.equal((await q.request(qroot)).status,204);assert.equal((await q.request(root)).status,403);
 assert.equal((await setup(qa,'live').request(qroot)).status,403);
 assert.equal(p.reads(),0);
});
test('canonical status is read-only and requires the correct owner',async()=>{
 const p=setup(prod,'live');
 assert.equal((await p.request(root,'POST')).status,401);assert.equal(p.reads(),0);
 assert.equal((await p.request(root,'POST','not-owner')).status,404);
 assert.equal(p.reads(),1);assert.equal(p.queries[0][1].patient_id,'not-owner');
 const r=await p.request(root,'POST','owner');assert.equal(r.status,200);assert.equal((await r.json()).status,'paid');
 assert.equal(p.queries[2][0],'care_payments');assert.equal(p.queries[2][1].order_id,'ORDER1');
});
