const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const {createHmac}=require('node:crypto');
const {runInNewContext}=require('node:vm');

const shared=readFileSync(new URL('file://'+__dirname+'/../supabase/functions/_shared/paytabs-env.ts'),'utf8').replace(/^export /gm,'');
const source=shared+'\n'+readFileSync(new URL('file://'+__dirname+'/../supabase/functions/paytabs-callback/index.ts'),'utf8').replace(/^import .*;\s*$/gm,'');
function setup(providerStatus='A',scenario={}){
  let handler, writes=0, providerCalls=0;
  const key='qa-synthetic-paytabs-key', webKey='synthetic-web-key';
  const cart=scenario.cart??(scenario.web?'BCW-1234567890ABCDEF12345678':'QA-CART');
  const row={id:'qa-payment',status:'pending',amount:'49.00',currency:'SAR',tran_ref:'QA-TXN',paid_at:null};
  const env={PAYTABS_MODE:'test',PAYTABS_TEST_PROFILE_ID:'1',PAYTABS_TEST_SERVER_KEY:key,PAYTABS_TEST_BASE_URL:'https://secure.paytabs.sa',
    PAYTABS_TEST_APP_URL:'https://app.qa.invalid/app.html',PAYTABS_TEST_CATALOG_URL:'https://raw.githubusercontent.com/Etminan2021/biocare/'+ 'a'.repeat(40)+'/catalog.js',
    SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fake'};
  if(scenario.web)Object.assign(env,{PAYTABS_MODE:'live',SUPABASE_URL:'https://jlibhpavbqfeegsehekm.supabase.co',PAYTABS_PROFILE_ID:'1',PAYTABS_BASE_URL:'https://secure.paytabs.sa',PAYTABS_SERVER_KEY:key,PAYTABS_BIOCAREDX_LIVE_SERVER_KEY:webKey});
  runInNewContext(stripTypeScriptTypes(source),{Response,Request,URL,TextDecoder,TextEncoder,Uint8Array,crypto,
    console:{error(){}},
    Deno:{env:{get:k=>env[k]},serve:fn=>{handler=fn}},
    async fetch(url,options){
      ++providerCalls;
      assert.equal(url.hostname,'secure.paytabs.sa');
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.Authorization,scenario.web?webKey:key);
      return Response.json({tran_type:scenario.type || 'Sale',profile_id:scenario.profile ?? 1,cart_id:cart,tran_ref:'QA-TXN',cart_currency:'SAR',cart_amount:scenario.amount||'49.00',
        payment_result:{response_status:providerStatus,transaction_time:'2026-12-04T08:00:00Z'}});
    },
    createClient:()=>({async rpc(){return {data:null,error:null}},
      from(table){
        assert.equal(table,'care_payments');
        let filter=null, values=null, projection=null;
        return {select(v){projection=v;return this},eq(){return this},
          update(v){values=v;return this},neq(k,v){filter=[k,v];return this},
          async maybeSingle(){
            if(!values)return {data:projection==='status'?{status:row.status}:{...row}};
            if(scenario.race){row.status='paid';row.paid_at='2026-12-04T07:59:00Z';}
            if(filter&&row[filter[0]]===filter[1])return {data:null,error:null};
            ++writes;Object.assign(row,values);
            return {data:{status:row.status},error:null};
          }};
      }
    })
  });
  async function callback(valid=true){
    const body=JSON.stringify({cart_id:cart,tran_ref:'QA-TXN'});
    const signature=valid?createHmac('sha256',scenario.web&&!scenario.wrongSigner?webKey:key).update(body).digest('hex'):'0'.repeat(64);
    const r=await handler(new Request('https://db.qa.invalid/functions/v1/paytabs-callback'+(scenario.web&&!scenario.noChannel?'?channel=biocare-web':''),{method:'POST',headers:{signature},body}));
    return [r.status,await r.json()];
  }
  return {callback,row,counts:()=>({writes,providerCalls})};
}
test('authorized success records paid once; replay preserves original payment timestamp',async()=>{
  const {callback,row,counts}=setup();
  assert.deepEqual(await callback(),[200,{ok:true,status:'paid'}]);
  const original=row.paid_at;
  assert.deepEqual(await callback(),[200,{ok:true,status:'paid'}]);
  assert.equal(row.paid_at,original);
  assert.equal(counts().writes,1);
});
test('late failed callback cannot overwrite concurrent paid write',async()=>{
  const {callback,row,counts}=setup('D',{race:true});
  assert.deepEqual(await callback(),[200,{ok:true,status:'paid'}]);
  assert.equal(row.paid_at,'2026-12-04T07:59:00Z');assert.equal(counts().writes,0);
});
test('ordinary verified failure still records failure without payment time',async()=>{
  const {callback,row,counts}=setup('D');
  assert.deepEqual(await callback(),[200,{ok:true,status:'failed'}]);
  assert.equal(row.paid_at,null);assert.equal(counts().writes,1);
});
test('bad signature and bad amount never update payment',async()=>{
  const {callback,counts}=setup('A',{amount:'55.00'});
  assert.equal((await callback(false))[0],401);
  assert.equal(counts().providerCalls,0);
  assert.equal((await callback())[0],409);
  assert.equal(counts().writes,0);
});

test('verified authorization or different profile does not mark a sale as paid',async()=>{
  for (const scenario of [{type:'Auth'},{type:'Refund'},{profile:2}]) {
    const {callback,counts}=setup('A',scenario);
    assert.equal((await callback())[0],409);
    assert.equal(counts().writes,0);
  }
});


test('dedicated callback settles with checkout disabled and rejects wrong channel or key',async()=>{
  const a=setup('A',{web:true});assert.equal((await a.callback())[0],200);
  for(const o of [{noChannel:true,wrongSigner:true},{wrongSigner:true},{cart:'QA-CART'}]){
    const b=setup('A',{web:true,...o});assert.ok([400,401].includes((await b.callback())[0]));assert.equal(b.counts().providerCalls,0);
  }
});
