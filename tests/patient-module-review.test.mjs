import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const root=new URL('../',import.meta.url);
const [profileSrc,cloudSrc,appSrc]=await Promise.all(['profile.js','biocare-cloud.js','app.js'].map(p=>readFile(new URL(p,root),'utf8')));
const escape=v=>String(v).replace(/</g,'&lt;');
const tick=()=>new Promise(r=>setImmediate(r));
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {resolve,promise}};
function profileHarness(){
 const loads=[], writes=[], rendered=[], toasts=[];
 let epoch=0;
 const elements={profileName:{value:'Original Name'},profilePhone:{value:'0500000000'},profileMessage:{style:{}},profileSaveBtn:{}};
 const state={window:{},authUser:{id:'A'},profile:()=>'',view:'profile',esc:escape,localStorage:{getItem:()=>null},
   document:{getElementById:id=>elements[id]},setTimeout,toast:value=>toasts.push(value),openLogin:()=>{},
   render:()=>rendered.push(state.profile()),
   patientIdentity:()=>state.authUser?{id:state.authUser.id,epoch}:null,
   stillPatient:owner=>!!owner&&owner.id===state.authUser?.id&&owner.epoch===epoch,
   initAuth:async()=>({
     from:table=>{assert.equal(table,'profiles');return {
       select:()=>({eq:(field,id)=>({maybeSingle:()=>{
         assert.equal(field,'id');
         const d=defer();loads.push({...d,id});return d.promise;
       }})}),
       upsert:row=>{const d=defer();writes.push({...d,row});return d.promise}
     }}
   }),
 };
 runInNewContext(profileSrc,state);
 return {state,loads,writes,rendered,toasts,elements,switchTo:id=>{
   state.authUser=id?{id}:null;epoch++;state.window.clearBiocareProfile();state.render();
 }};
}
test('delayed account A read cannot render under B or contaminate B state',async()=>{
 const t=profileHarness();
 await tick();assert.equal(t.loads[0].id,'A');
 t.switchTo('B');
 await tick();assert.equal(t.loads[1].id,'B');
 t.loads[0].resolve({data:{id:'A',full_name:'Private A'}});
 await tick();assert.doesNotMatch(t.state.profile(),/Private A/);
 t.loads[1].resolve({data:{id:'B',full_name:'Private B'}});
 await tick();assert.match(t.state.profile(),/Private B/);
 assert.doesNotMatch(t.state.profile(),/Private A/);
});
test('same user signing out/in invalidates older epoch and mis-scoped reads',async()=>{
 const t=profileHarness();await tick();
 t.switchTo(null);t.switchTo('A');await tick();
 t.loads[0].resolve({data:{id:'A',full_name:'Stale old login'}});
 await tick();assert.doesNotMatch(t.state.profile(),/Stale old login/);
 t.loads[1].resolve({data:{id:'B',full_name:'Unexpected other'}});
 await tick();assert.match(t.state.profile(),/تعذر تحميل بيانات الحساب/);
 assert.doesNotMatch(t.state.profile(),/Unexpected other/);
 assert.match(t.state.profile(),/id="profileSaveBtn" disabled/);
 t.state.window.retryBiocareProfile();await tick();assert.equal(t.loads[2].id,'A');
});
test('late save uses original owner and cannot render or toast into replacement account',async()=>{
 const t=profileHarness();await tick();
 t.loads[0].resolve({data:{id:'A',full_name:'Current A'}});await tick();
 const p=t.state.window.saveProfile({preventDefault(){}});
 await tick();assert.equal(t.writes[0].row.id,'A');
 t.switchTo('B');await tick();
 t.writes[0].resolve({error:null});await p;
 assert.deepEqual(t.toasts,[]);
 assert.doesNotMatch(t.state.profile(),/Original Name|Current A/);
});

const appointment=(owner,order='QA-1',date='2026-12-10',time='<script>')=>({
 patient_id:owner,order_number:order,service_type:'lab',status:'received',
 care_lab_booking_details:[{branch_key:'jazan-airport',requested_date:date,preferred_period:time}],
});
function cloudHarness(owner='A'){
 let el, seq=0, lastModal;
 const requests=[];
 const db={from:table=>{
   const request={table,conditions:[],methods:[]};requests.push(request);
   const d=defer();Object.assign(request,d);
   const chain={};
   for(const method of ['select','eq','in','order','limit']){
     chain[method]=(...args)=>{request.methods.push([method,...args]);return chain};
   }
   chain.then=(ok,no)=>d.promise.then(ok,no);
   return chain;
 }};
 const ctx={window:{},authUser:owner?{id:owner}:null,initAuth:async()=>db,supabaseClient:db,
  booking:()=>'',home:()=>'',document:{
    getElementById:id=>['bcAppointments','bcCloudNotifications','bcCloudOrders'].includes(id)?el:null,
  },openModal:html=>{
    if(el)el.isConnected=false;
    lastModal=html;el={textContent:'',innerHTML:'',isConnected:true,insertAdjacentHTML(){}};
  },patientIdentity:()=>ctx.authUser?{id:ctx.authUser.id,epoch:seq}:null,
  stillPatient:p=>!!p&&p.id===ctx.authUser?.id&&p.epoch===seq,
  setInterval:()=>1,clearInterval:()=>{},
 };
 runInNewContext(cloudSrc,ctx);
 return {ctx,requests,get el(){return el},get html(){return lastModal},switchTo:id=>{ctx.authUser=id?{id}:null;seq++;if(el)el.isConnected=false}};
}
test('appointments query existing booked slots by patient and excludes other, generic or malformed records',async()=>{
 const t=cloudHarness(), pending=t.ctx.window.showAppointments();await tick();
 assert.equal(t.requests[0].table,'care_orders');
 assert.match(t.requests[0].methods[0][1],/care_lab_booking_details!inner/);
 assert.match(JSON.stringify(t.requests[0].methods),/\["eq","patient_id","A"\]/);
 t.requests[0].resolve({data:[appointment('A'),appointment('B','OTHER'),appointment('A','BAD','2026-1-01'),
  {...appointment('A','MISSING'),care_lab_booking_details:null}, {...appointment('A','GENERIC'),service_type:'doctor'}]});
 await pending;
 assert.match(t.html,/data-private-patient/);
 assert.match(t.el.innerHTML,/QA-1|جازان/);
 assert.match(t.el.innerHTML,/التاريخ المطلوب/);
 assert.match(t.el.innerHTML,/&lt;script&gt;/);
 assert.doesNotMatch(t.el.innerHTML,/<script>|OTHER|BAD|MISSING|GENERIC/);
});
test('no authenticated appointments query for signed out visitor, and stale results do not repopulate closed modal',async()=>{
 const visitor=cloudHarness(null);await visitor.ctx.window.showAppointments();
 assert.equal(visitor.requests.length,0);assert.match(visitor.el.textContent,/تسجيل الدخول/);
 const first=cloudHarness();const pending=first.ctx.window.showAppointments();await tick();
 const old=first.el;
 first.switchTo('B');
 first.requests[0].resolve({data:[appointment('A','STALE-APPOINTMENT')]});
 await pending;assert.equal(old.innerHTML,'');
});
test('notification query and rendering are owner-scoped, stale content rejected',async()=>{
 const t=cloudHarness();const pending=t.ctx.window.showNotifications();await tick();
 assert.equal(t.requests[0].table,'care_notifications');
 assert.match(JSON.stringify(t.requests[0].methods),/\["eq","patient_id","A"\]/);
 const old=t.el;t.switchTo('B');t.requests[0].resolve({data:[{title:'private'}]});await pending;
 assert.equal(old.innerHTML,'');
 assert.match(appSrc,/notifyBtn'\)\.onclick=\(\)=>window\.showNotifications\(\)/);
});
test('corrupt browser cart does not brick app; well-formed stored selection is preserved',()=>{
 const fn=appSrc.slice(appSrc.indexOf('function restoreBiocareCart()'),appSrc.indexOf('let selected=restoreBiocareCart()'));
 const restored=x=>JSON.parse(JSON.stringify(runInNewContext(fn+';restoreBiocareCart()', {localStorage:{getItem:()=>x}})));
 assert.deepEqual(restored('{'),[]);
 assert.deepEqual(restored('{"name":"not a list"}'),[]);
 assert.deepEqual(restored('[null,{},{"name":"CBC","price":55}]'),[{name:'CBC',price:55}]);
});

const [locationSrc,teamSrc]=await Promise.all(['biocare-location.js','biocare-team-provider.js'].map(p=>readFile(new URL(p,root),'utf8')));
function trackingHarness(load){
 const button={};let out,modalHtml,signedIn=true;
 const state={window:{BIOCARE_TEAM_LOCATION_PROVIDER:{getLocation:load}},document:{
   head:{appendChild(){}},createElement:()=>({}),getElementById:id=>id==='bcLiveTeamMap'?out:null,
  },openModal:html=>{modalHtml=html;out={innerHTML:'',textContent:'',isConnected:true,querySelector:()=>button}},
  setInterval:()=>123,clearInterval:()=>{},alert:()=>{},patientIdentity:()=>signedIn?{id:'A'}:null,
  stillPatient:p=>signedIn&&p?.id==='A'};
 runInNewContext(locationSrc,state);
 return {state,button,get out(){return out},get modal(){return modalHtml},signOut(){signedIn=false;if(out)out.isConnected=false}};
}
test('visit map is private until a separate click, then sends rounded rather than precise staff coordinates',async()=>{
 const t=trackingHarness(async key=>{assert.equal(key,'QA-VISIT-1');return {active:true,lat:16.992234,lon:42.559918,updated_at:'Synthetic proof'}});
 await t.state.window.biocareTrackTeam('QA-VISIT-1');
 assert.match(t.modal,/data-private-patient/);
 assert.doesNotMatch(t.out.innerHTML,/iframe|16\.992234|42\.559918/);
 t.button.onclick();await tick();
 assert.match(t.out.innerHTML,/<iframe/);
 assert.match(t.out.innerHTML,/marker=16\.992%2C42\.56/);
 assert.doesNotMatch(t.out.innerHTML,/16\.992234|42\.559918/);
});
test('team tracker suppresses result received after account change and RPC binds requested order number',async()=>{
 const delayed=defer(), t=trackingHarness(()=>delayed.promise);
 const tracking=t.state.window.biocareTrackTeam('QA-VISIT-1');await tick();
 t.signOut();delayed.resolve({active:true,lat:16.992234,lon:42.559918});await tracking;
 assert.equal(t.out.innerHTML,'');
 const result=defer();let owner=true;
 const state={window:{},patientIdentity:()=>({id:'A'}),stillPatient:()=>owner,initAuth:async()=>({
   rpc:(name,args)=>{assert.equal(name,'care_patient_team_location');assert.equal(args.p_order_number,'QA-SECOND');return result.promise}
 })};
 runInNewContext(teamSrc,state);
 const request=state.window.BIOCARE_TEAM_LOCATION_PROVIDER.getLocation('QA-SECOND');await tick();owner=false;
 result.resolve({data:[{active:true,lat:1,lon:2}]});
 assert.equal(await request,null);
});
test('tracking button uses its rendered order card, not a second result list indexed by position',()=>{
 assert.match(cloudSrc,/biocareTrackTeam\(this\.closest\('\[data-order\]'\)\.dataset\.order\)/);
 assert.doesNotMatch(locationSrc,/cards\[i\]|care_orders/);
 assert.doesNotMatch(locationSrc,/موقع المنزل: \$\{mapUrl\}|جوال التواصل: \$\{phone\}/);
});
