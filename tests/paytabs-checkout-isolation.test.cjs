const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const {gzipSync}=require('node:zlib');
const {runInNewContext}=require('node:vm');

const read=(p)=>readFileSync(new URL('file://'+__dirname+'/../'+p),'utf8').replace(/^import .*;\s*$/gm,'').replace(/^export /gm,'');
const shared=read('supabase/functions/_shared/paytabs-env.ts');
const checkout=read('supabase/functions/paytabs-create-payment-v3/index.ts');
const prod='https://jlibhpavbqfeegsehekm.supabase.co', qa='https://abcdefghijklmnopqrst.supabase.co';
const qaOrigin='https://qa.biocare.example';
const qaCatalog='https://raw.githubusercontent.com/Etminan2021/biocare/'+'a'.repeat(40)+'/catalog.js';
const testEnv={SUPABASE_URL:qa,SUPABASE_SERVICE_ROLE_KEY:'fake-db-only',PAYTABS_MODE:'test',
  PAYTABS_TEST_PROFILE_ID:'17',PAYTABS_TEST_SERVER_KEY:'fake-test-only',PAYTABS_TEST_BASE_URL:'https://secure.paytabs.sa',
  PAYTABS_TEST_APP_URL:qaOrigin+'/app.html',PAYTABS_TEST_CATALOG_URL:qaCatalog,
  PAYTABS_PROFILE_ID:'55',PAYTABS_SERVER_KEY:'synthetic-live-must-not-use',PAYTABS_BASE_URL:'https://secure.paytabs.com'};
const liveEnv={SUPABASE_URL:prod,SUPABASE_SERVICE_ROLE_KEY:'fake-db-only',
  PAYTABS_PROFILE_ID:'55',PAYTABS_SERVER_KEY:'synthetic-live',PAYTABS_BASE_URL:'https://secure.paytabs.sa'};
const readConfig=(env)=>runInNewContext(stripTypeScriptTypes(shared+'\nreadPaytabsEnvironment(k=>env[k])'),{URL,env});
const compressed=gzipSync(JSON.stringify({tests:[{code:'CBC',name:'CBC',price:49}],packages:[]})).toString('base64');

function setup({env=testEnv, badPrice=false, duplicate=false, paidDuringInit=false, owner=true}={}) {
  let handler, providerCalls=0, vaultCalls=0, stored=null, payload=null;
  const standard={
    care_orders:{data:owner?{id:'synthetic-order',patient_id:'owner-1',status:'received',service_type:'lab'}:null},
    care_lab_booking_details:{data:{customer_type:'saudi',pricing_complete:true,total_snapshot:badPrice?48:49}},
    care_lab_booking_items:{data:[{item_type:'test',item_ref:'CBC'}]},
    care_catalog_custom:{data:[]},care_catalog_overrides:{data:[]},
  };
  runInNewContext(stripTypeScriptTypes(shared+'\n'+checkout),{
    Response,Request,URL,Headers,crypto,Blob,DecompressionStream,atob,Uint8Array,
    console:{error(){}},Deno:{env:{get:k=>env[k]},serve:fn=>{handler=fn}},
    createClient:()=>({auth:{async getUser(){return {data:{user:{id:'owner-1'}}}}},rpc:async()=>{vaultCalls++;return {data:null};},
      from(table){
        let op='select', value, projection, guard=false;
        function resolve(){
          if(table!=='care_payments')return standard[table];
          if(op==='insert'){
            if(duplicate)return {error:{code:'23505'}};
            stored={id:'test-pay',...value};
            return {data:{id:stored.id}};
          }
          if(op==='update'){
            if(paidDuringInit)stored.status='paid';
            if(guard && stored.status==='paid')return {data:null};
            Object.assign(stored,value);
            return {data:{id:stored.id}};
          }
          if(projection==='status')return {data:{status:stored?.status}};
          return {data:null};
        }
        return {select(v){projection=v;return this},eq(){return this},in(){return this},order(){return this},limit(){return this},
          insert(v){op='insert';value=v;return this},update(v){op='update';value=v;return this},
          neq(k,v){guard=k==='status'&&v==='paid';return this},single:async()=>resolve(),maybeSingle:async()=>resolve(),
          then(accept,reject){return Promise.resolve(resolve()).then(accept,reject)}};
      }
    }),
    async fetch(raw,options){
      assert.equal(options.redirect,'error');
      const url=new URL(raw);
      if(url.hostname==='raw.githubusercontent.com'){
        assert.ok([qaCatalog,'https://raw.githubusercontent.com/Etminan2021/biocare/main/catalog.js'].includes(url.href));
        return new Response('const b64="'+compressed+'"');
      }
      ++providerCalls;
      assert.equal(url.href,'https://secure.paytabs.sa/payment/request');
      assert.equal(options.headers.Authorization,env.PAYTABS_BIOCAREDX_LIVE_SERVER_KEY||'fake-test-only');
      payload=JSON.parse(options.body);
      return Response.json({redirect_url:'https://secure.paytabs.sa/payment/page/TEST-STUB',tran_ref:'TST0000000000000'});
    },
  });
  async function request({origin=qaOrigin,method='POST',session=true}={}){
    const headers=origin?{origin}:{};
    if(session)headers.authorization='Bearer synthetic-only';
    return handler(new Request('https://db.invalid/functions/v1/paytabs-create-payment-v3',{method,headers,
      ...(method==='POST'?{body:JSON.stringify({order_number:'BIO-0123456789AB'})}:{})}));
  }
  return {request,stats:()=>({providerCalls,vaultCalls,stored,payload})};
}

test('test settings cannot use live project, origins, merchant fallback, URLs or mutable catalog',()=>{
  const c=readConfig(testEnv);
  assert.equal(c.callbackUrl,qa+'/functions/v1/paytabs-callback');
  assert.equal(c.returnUrl,qaOrigin+'/app.html?payment=return');
  assert.equal(c.serverKey,'fake-test-only');
  for(const patch of [{SUPABASE_URL:prod},{PAYTABS_MODE:'live'},{PAYTABS_TEST_SERVER_KEY:''},
    {PAYTABS_TEST_APP_URL:'https://biocaredx.com/app.html'},
    {PAYTABS_TEST_BASE_URL:'https://secure.paytabs.sa.evil.test'},
    {PAYTABS_TEST_BASE_URL:'https://secure.paytabs.sa:8443'},
    {PAYTABS_TEST_CATALOG_URL:'https://raw.githubusercontent.com/Etminan2021/biocare/main/catalog.js'}]){
    assert.equal(readConfig({...testEnv,...patch}),null);
  }
  assert.equal(readConfig(liveEnv).callbackUrl,prod+'/functions/v1/paytabs-callback');
});

test('canonical domain requires an explicit launch switch; legacy and isolated test behavior stay intact',async()=>{
  const stagedLive=setup({env:liveEnv});
  for(const method of ['OPTIONS','POST']){
    const blocked=await stagedLive.request({method,origin:'https://biocaredx.com'});
    assert.equal(blocked.status,403);
    assert.equal(blocked.headers.get('access-control-allow-origin'),null);
  }
  assert.equal(stagedLive.stats().providerCalls,0);
  assert.equal(stagedLive.stats().vaultCalls,0);
  assert.equal((await stagedLive.request({method:'OPTIONS',origin:'https://etminan2021.github.io'})).status,204);
  const live=setup({env:{...liveEnv,PAYTABS_BIOCAREDX_LIVE_CHECKOUT:'true'}});
  for(const origin of ['https://biocaredx.com','https://etminan2021.github.io']){
    const res=await live.request({method:'OPTIONS',origin});
    assert.equal(res.status,204); assert.equal(res.headers.get('access-control-allow-origin'),origin);
  }
  const qaStage=setup();
  assert.equal((await qaStage.request({method:'OPTIONS',origin:'https://biocaredx.com'})).status,403);
  assert.equal((await qaStage.request({method:'OPTIONS'})).status,204);
  assert.equal(qaStage.stats().providerCalls,0);
});

test('synthetic checkout sends sale for pinned price to test profile and QA-only callback',async()=>{
  const c=setup();
  const res=await c.request();
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.amount,49);
  const {providerCalls,vaultCalls,stored,payload}=c.stats();
  assert.equal(providerCalls,1); assert.equal(vaultCalls,0);
  assert.equal(stored.status,'pending');
  assert.equal(payload.profile_id,17);
  assert.equal(payload.tran_type,'sale');
  assert.equal(payload.cart_currency,'SAR');
  assert.equal(payload.callback,qa+'/functions/v1/paytabs-callback');
  assert.equal(payload.return,qaOrigin+'/app.html?payment=return');
});

test('no provider call for missing auth, wrong account, changed price or concurrent intent',async()=>{
  for(const [opts,req,status,code] of [
    [{},{session:false},401,'AUTH_REQUIRED'],
    [{owner:false},{},404,'ORDER_NOT_FOUND'],
    [{badPrice:true},{},409,'BOOKING_PRICE_CHANGED'],
    [{duplicate:true},{},409,'PAYMENT_IN_PROGRESS']
  ]){
    const c=setup(opts);
    const res=await c.request(req);
    assert.equal(res.status,status);
    assert.equal((await res.json()).code,code);
    assert.equal(c.stats().providerCalls,0);
  }
});

test('late checkout initialization cannot revert an approved payment',async()=>{
  const c=setup({paidDuringInit:true});
  const res=await c.request();
  assert.equal(res.status,409);
  assert.equal((await res.json()).code,'ALREADY_PAID');
  assert.equal(c.stats().stored.status,'paid');
});


test('live BioCare checkout refuses legacy key and assigns a dedicated callback',async()=>{
  const origin='https://biocaredx.com', env={...liveEnv,PAYTABS_BIOCAREDX_LIVE_CHECKOUT:'true'};
  const missing=setup({env});
  assert.equal((await missing.request({origin})).status,500);
  assert.equal(missing.stats().providerCalls,0);
  assert.equal(missing.stats().vaultCalls,0);
  const c=setup({env:{...env,PAYTABS_BIOCAREDX_LIVE_SERVER_KEY:'dedicated-fixture-not-real'}});
  assert.equal((await c.request({origin})).status,200);
  const {payload,vaultCalls}=c.stats();
  assert.equal(vaultCalls,0);
  assert.match(payload.cart_id,/^BCW-[A-F0-9]{24}$/);
  assert.equal(payload.callback,prod+'/functions/v1/paytabs-callback?channel=biocare-web');
});
