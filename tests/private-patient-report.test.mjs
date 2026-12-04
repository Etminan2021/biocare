import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const source=(await readFile(new URL('../supabase/functions/private-patient-report/index.ts',import.meta.url),'utf8')).replace(/^import .*;\s*$/gm,'');
const origin='https://patient-app.invalid', endpoint='https://lab-isolated.invalid/api/integration/patient-report';
const p1='12345678-1234-4000-8000-000000000001',p2='12345678-1234-4000-8000-000000000002';
const key='synthetic-dedicated-edge-report-key-1234';
const binding={source_booking_id:'BOOK-1',source_patient_id:p1,report_id:'RPT-1'};
const artifact={ok:true,reportProtocol:1,report:{
  id:'RPT-1',orderId:'BOOK-1',patientName:'Synthetic patient',issuedAt:'2026-12-04T10:00:00Z',reviewerSignedAt:'2026-12-04T10:01:00Z',
  branch:'QA Lab',summary:'Synthetic summary',privateLegacyUrl:'https://never-return.invalid',markers:[{
    code:'TEST',name:'Synthetic Test',value:4.5,unit:'unit',low:1,high:6,flag:'NORMAL',explanation:null,internalNote:'do not send',
  }],
}};
function setup({deniedInLIS=false,wrongReport=false,revokeOnRead=false,settings={},upstreamAdapter}={}){
  const track={upstream:0,auth:0,lookups:0};
  let handler;
  runInNewContext(stripTypeScriptTypes(source),{
    Headers,Request,Response,URL,AbortSignal,
    Deno:{serve:fn=>{handler=fn},env:{get:k=>({
      SUPABASE_URL:'https://database.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service-role',BIOCARE_REPORT_APP_ORIGINS:origin,
      BIOCARE_PRIVATE_LIS_REPORT_ENDPOINT:endpoint,BIOCARE_PRIVATE_LIS_REPORT_KEY:key,...settings,
    })[k]}},
    createClient:()=>({
      auth:{getUser:async token=>{track.auth++;return {data:{user:token==='owner.jwt'?{id:p1}:token==='other.jwt'?{id:p2}:null}}}},
      rpc:(name,args)=>({maybeSingle:async()=>{
        assert.equal(name,'care_private_report_access_v1');track.lookups++;
        return {data:args.p_order_number==='BOOK-1'&&args.p_user_id===p1&&!(revokeOnRead&&track.lookups>1)?binding:null};
      }}),
    }),
    fetch:async (url,opts)=>{
      assert.equal(String(url),endpoint);
      assert.equal(opts.redirect,'error');
      assert.equal(opts.cache,'no-store');
      assert.deepEqual(Object.keys(opts.headers).sort(),['content-type','x-biocare-report-key']);
      assert.equal(opts.headers['x-biocare-report-key'],key);
      assert.deepEqual(JSON.parse(opts.body),{bookingId:'BOOK-1',patientId:p1,reportId:'RPT-1'});
      track.upstream++;
      if(upstreamAdapter)return upstreamAdapter(url,opts);
      if(deniedInLIS)return Response.json({error:'report_not_found'},{status:404});
      return Response.json(wrongReport?{...artifact,report:{...artifact.report,id:'OTHER'}}:artifact);
    },
  });
  return {track,request:(token='owner.jwt', body={bookingId:'BOOK-1'},requestOrigin=origin)=>handler(new Request('https://database.invalid/functions/v1/private-patient-report',{
    method:'POST',headers:{origin:requestOrigin,'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
  }))};
}

test('owner gets allowlisted private clinical data, with no transferable report URL or cache',async()=>{
  const {track,request}=setup();
  const r=await request();
  assert.equal(r.status,200);
  assert.match(r.headers.get('cache-control'),/no-store/);
  const data=await r.json();
  assert.equal(data.report.patientName,'Synthetic patient');
  assert.equal(data.report.markers[0].value,4.5);
  assert.equal(data.report.markers[0].internalNote,undefined);
  assert.equal(data.report.privateLegacyUrl,undefined);
  assert.equal(data.report.orderId,undefined);
  assert.equal(track.lookups,2);
  assert.equal(track.upstream,1);
});
test('signed out, forged JWT, invalid origin, and other owner never access LIS',async()=>{
  const {track,request}=setup();
  assert.equal((await request(null)).status,401);
  assert.equal((await request('manipulated.jwt')).status,401);
  assert.equal((await request('owner.jwt',{bookingId:'BOOK-1'},'https://wrong.invalid')).status,403);
  assert.equal((await request('other.jwt',{bookingId:'BOOK-1',patientId:p1,reportId:'RPT-1'})).status,404);
  assert.equal((await request('owner.jwt',{bookingId:'BOOK-2'})).status,404);
  assert.equal(track.upstream,0);
});
test('LIS denial, different report identity and removal during retrieval cannot reveal data',async()=>{
  for(const flags of [{deniedInLIS:true},{wrongReport:true},{revokeOnRead:true}]){
    const {track,request}=setup(flags);
    const result=await request();
    assert.equal(result.status,404);
    assert.deepEqual(await result.json(),{error:'report_unavailable'});
    assert.equal(track.upstream,1);
  }
});
test('unconfigured/misconfigured dedicated endpoint fails closed',async()=>{
  for(const settings of [
    {BIOCARE_PRIVATE_LIS_REPORT_ENDPOINT:''},{BIOCARE_PRIVATE_LIS_REPORT_KEY:'short'},
    {BIOCARE_PRIVATE_LIS_REPORT_ENDPOINT:'https://lab-isolated.invalid/different'},
    {BIOCARE_PRIVATE_LIS_REPORT_ENDPOINT:'http://lab-isolated.invalid/api/integration/patient-report'},
  ]){
    const {track,request}=setup({settings});
    assert.equal((await request()).status,503);
    assert.equal(track.upstream,0);
  }
});
