const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const {createHash}=require('node:crypto');
const {runInNewContext}=require('node:vm');

const source=readFileSync(new URL('file://'+__dirname+'/../supabase/functions/lis-integration/index.ts'),'utf8').replace(/^import .*;\s*$/gm,'');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function app(n,options={}) {
  const queries=[];
  let handler;
  const rows=Array.from({length:n},(_,i)=>({
    id:uuid(i+1), order_number:'qa-'+(i+1), patient_id:null,
    created_at:'2026-12-04T08:00:00Z',updated_at:'2026-12-04T08:00:00Z',status:options.orderStatus||'received',
    care_payments: i===200 ? [{status:'paid'}] : [],
    care_lab_booking_items:[], care_lab_booking_details:null,
  })).reverse().concat([{id:uuid(999999),service_type:'other'}]);
  const env={SUPABASE_URL:'https://qa.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic-test',
    LIS_BRIDGE_KEY_SHA256:createHash('sha256').update('synthetic-bridge-key').digest('hex'),...options};
  runInNewContext(stripTypeScriptTypes(source),{Response,Request,URL,TextEncoder,crypto,
    console:{error(){}},Deno:{env:{get:k=>env[k]},serve:fn=>{handler=fn}},
    createClient:()=>({from(table){
      assert.equal(table,'care_orders');
      const q={};
      queries.push(q);
      return {select(){return this},eq(field,v){assert.equal(field,'service_type');assert.equal(v,'lab');return this},
        order(field,opts){assert.equal(field,'id');assert.equal(opts.ascending,true);return this},
        limit(n){q.limit=n;return this},gt(field,cursor){assert.equal(field,'id');q.cursor=cursor;return this},
        then(resolve){resolve({data:rows.filter(o=>!o.service_type && (!q.cursor||o.id>q.cursor)).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,q.limit)});}
      };
    }})
  });
  async function get(q='',key='synthetic-bridge-key'){
    const r=await handler(new Request('https://qa.invalid/functions/v1/lis-integration'+q,{headers:{'x-biocare-integration-key':key}}));
    return [r.status,await r.json()];
  }
  return {get,queries};
}
test('serves all 401 same-timestamp bookings exactly once across pages; preserves payment',async()=>{
  const {get,queries}=app(401);
  const collected=[];
  let cursor=null;
  for(const expected of [200,200,1]){
    const [status,data]=await get(cursor?'?cursor='+cursor:'');
    assert.equal(status,200);assert.equal(data.schemaVersion,2);assert.equal(data.count,expected);
    collected.push(...data.events);cursor=data.nextCursor;
  }
  assert.equal(cursor,null);assert.equal(collected.length,401);
  assert.equal(new Set(collected.map(e=>e.order.id)).size,401);
  assert.equal(collected[200].order.paymentStatus,'paid');
  assert.deepEqual(queries.map(q=>[q.limit,q.cursor||null]),[[201,null],[201,uuid(200)],[201,uuid(400)]]);
});
test('exact page and empty page both explicitly terminate',async()=>{
  const {get}=app(200);
  const [a,b]=await get();assert.equal(a,200);assert.equal(b.count,200);assert.equal(b.nextCursor,null);
  const [c,d]=await get('?cursor='+uuid(200));assert.equal(c,200);assert.equal(d.count,0);assert.equal(d.nextCursor,null);
});
test('bad, repeated and empty cursors never reach orders query',async()=>{
  const {get,queries}=app(20);
  for(const q of ['?cursor=bad','?cursor=','?cursor='+uuid(1)+'&cursor='+uuid(2)]){
    const [s,data]=await get(q);assert.equal(s,400);assert.equal(data.error,'invalid_cursor');
  }
  assert.equal(queries.length,0);
});
test('missing or incorrect bridge credentials expose no order data',async()=>{
  const a=app(20);
  for(const key of ['','wrong']){const [s,data]=await a.get('',key);assert.equal(s,401);assert.equal(data.events,undefined);}
  assert.equal(a.queries.length,0);
  const b=app(20,{LIS_BRIDGE_KEY_SHA256:''});
  assert.equal((await b.get())[0],503);assert.equal(b.queries.length,0);
});

test('patient statuses translate to the actual LIS inbound status contract',async()=>{
  const pairs={received:'requested',confirmed:'confirmed',assigned:'confirmed',
    en_route:'confirmed',arrived:'confirmed',sample_collected:'collected',processing:'processing',
    review:'review',ready:'completed',completed:'completed',cancelled:'cancelled'};
  for(const [orderStatus,expected] of Object.entries(pairs)){
    const {get}=app(1,{orderStatus});
    const [status,body]=await get();
    assert.equal(status,200);
    assert.equal(body.events[0].order.status,expected,orderStatus);
  }
});
