const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const {createHash}=require('node:crypto');
const {runInNewContext}=require('node:vm');

const source=(process.env.BIOCARE_LIS_BRIDGE_SOURCE || readFileSync(require('node:path').join(__dirname,'../supabase/functions/lis-integration/index.ts'),'utf8')).replace(/^import .*;\s*$/gm,'');
const patientId='00000000-0000-4000-8000-000000000001';
const bookingId='BC-QA-1';
const approval={event:'report.approved',bookingId,patientId,reportId:'RPT-1',status:'final',channel:'APP',eventId:'lis-outbox:OUT-1',message:'should not persist'};
const key='synthetic-bridge-key';
function app({dbReply,orderStatus='review',raceStatus}={}){
  const operations=[];
  let handler;
  const env={SUPABASE_URL:'https://qa.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic-test',
    LIS_BRIDGE_KEY_SHA256:createHash('sha256').update(key).digest('hex')};
  runInNewContext(stripTypeScriptTypes(source), {Response,Request,URL,TextEncoder,crypto,
    console:{error(){}},Deno:{env:{get:k=>env[k]},serve:fn=>{handler=fn}},
    createClient:()=>({
      async rpc(name,body){operations.push(['rpc',name,body]);return dbReply || {data:{outcome:'applied',bookingId,status:'completed'}};},
      from(table) {
        if(table!=='care_orders')return {async insert(value){operations.push(['insert',table,value]);return {};}};
        let updating;
        return {
          select(){return this;}, eq(){return this;}, limit(){return this;},
          not(field,method,opts){operations.push(['not',field,method,opts]);return this;},
          neq(field,value){operations.push(['neq',field,value]);return this;},
          update(data){updating=data;operations.push(['update',table,data]);return this;},
          async maybeSingle(){
            if(!updating)return {data:{id:'internal',patient_id:patientId,order_number:bookingId,status:orderStatus}};
            return {data:['ready','completed','cancelled',updating.status].includes(raceStatus||orderStatus)?null:{status:updating.status}};
          },
        };
      },
    }),
  });
  return {operations,async post(body,credential=key){
    const r=await handler(new Request('https://qa.invalid/functions/v1/lis-integration',{method:'POST',body:JSON.stringify(body),headers:{'x-biocare-integration-key':credential}}));
    return [r.status,await r.json()];
  }};
}
const native=x=>JSON.parse(JSON.stringify(x));

test('valid APP approval calls the atomic RPC only; ignores incoming message and billing metadata',async()=>{
  const t=app();
  const [status,data]=await t.post({...approval,paymentStatus:'paid'});
  assert.equal(status,200);
  assert.deepEqual(data,{ok:true,notificationProtocol:1,duplicate:false,bookingId,status:'completed'});
  assert.deepEqual(native(t.operations),[['rpc','care_apply_lis_result_approval_v1',{
    p_booking_id:bookingId,p_report_id:'RPT-1',p_event_id:'lis-outbox:OUT-1',p_patient_id:patientId}]]);
});
test('legacy approval without channel/eventId executes same RPC and acknowledges exact duplicate',async()=>{
  const t=app({dbReply:{data:{outcome:'duplicate',bookingId,status:'completed'}}});
  const [status,data]=await t.post({event:'report.approved',bookingId,reportId:'RPT-1',status:'final'});
  assert.equal(status,200);
  assert.equal(data.duplicate,true);
  assert.equal(data.notificationProtocol,1);
  assert.equal(t.operations.length,1);
  assert.equal(t.operations[0][2].p_event_id,null);
  assert.equal(t.operations[0][2].p_patient_id,null);
});
test('invalid and non-APP payloads do not call the RPC or the legacy write flow',async()=>{
  const t=app();
  for(const change of [{reportId:''},{status:'processing'},{eventId:''},{eventId:'dumb'},{patientId:'bad'},{report:{url:'https://qa.invalid/report'}}]){
    assert.equal((await t.post({...approval,...change}))[0],400);
  }
  for(const channel of ['SMS','WHATSAPP']) assert.equal((await t.post({...approval,channel}))[0],422);
  assert.equal((await t.post({bookingId,status:'completed',report:{url:'https://qa.invalid/report'}}))[0],422);
  assert.equal((await t.post(approval,'incorrect'))[0],401);
  assert.deepEqual(t.operations,[]);
});
test('RPC errors cannot be acknowledged as delivery', async()=>{
  for(const [outcome,status] of [['booking_not_found',404],['patient_mismatch',409],['booking_cancelled',409],['event_id_conflict',409],['bad_result',500]]){
    const t=app({dbReply:{data:{outcome}}});
    const [code,data]=await t.post(approval);
    assert.equal(code,status);
    assert.equal(data.notificationProtocol,undefined);
    assert.equal(t.operations.length,1);
  }
  assert.equal((await app({dbReply:{error:{code:'PGRST202'}}}).post(approval))[0],500);
});
test('late legacy status cannot regress final state and produces no progress notification',async()=>{
  for(const options of [{orderStatus:'completed'},{orderStatus:'cancelled'},{orderStatus:'ready'},{orderStatus:'review',raceStatus:'completed'}]){
    const t=app(options);
    const [status,data]=await t.post({bookingId,status:'processing'});
    assert.equal(status,200);assert.equal(data.skipped,true);
    assert.ok(t.operations.some(op=>op[0]==='not' && op[3]==='(ready,completed,cancelled)'));
    assert.ok(!t.operations.some(op=>op[0]==='insert'));
  }
});
test('ordinary non-terminal legacy status progression remains operational',async()=>{
  const t=app({orderStatus:'processing'});
  const [status,data]=await t.post({bookingId,status:'review'});
  assert.equal(status,200);
  assert.equal(data.status,'review');
  assert.deepEqual(t.operations.filter(op=>op[0]==='insert').map(op=>op[1]),['care_order_events','care_notifications']);
});
