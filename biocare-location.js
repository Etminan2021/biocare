/* Biocare home location + privacy-aware live visit tracking */
(()=>{'use strict';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const homeTypes=new Set(['doctor','nursing','physio','labs']);
let customerPosition=null;
let locationRevision=0;
let trackingTimer=null;
const css=document.createElement('style');
css.textContent=`
.bc-location-panel{border:1px solid #d9e8df;border-radius:15px;padding:13px;margin:14px 0;background:#f7fbf9;max-width:100%;overflow-wrap:anywhere}
.bc-location-panel button,.bc-map-btn{border:0;background:#24583f;color:#fff;border-radius:11px;padding:11px 14px;font-weight:700;margin:7px 0}
.bc-location-panel a{color:#176744;overflow-wrap:anywhere}
.bc-map-frame{width:100%;height:260px;border:0;border-radius:14px;background:#eef4f0}
.bc-location-help{font-size:12px;color:#65766e;line-height:1.8}
`;
document.head.appendChild(css);
function insertLocation(){
 const form=document.getElementById('biocareServiceForm');
 if(!form||document.getElementById('bcLocationPanel'))return;
 customerPosition=null;locationRevision++;
 form.closest('.bio-care-shell')?.setAttribute('data-private-patient','');
 const el=document.createElement('div');
 el.className='bc-location-panel';el.id='bcLocationPanel';
 el.innerHTML=`<strong>📍 مشاركة موقع المنزل (اختياري)</strong>
 <p class="bc-location-help">اضغط لتحديد موقعك بعد موافقتك. يمكنك مراجعة الموقع قبل مشاركته مع خدمة العملاء. لا يتم تتبع موقعك باستمرار.</p>
 <button type="button" onclick="biocarePickLocation()">تحديد موقعي الحالي</button>
 <div id="bcLocationResult" aria-live="polite"></div>`;
 const area=form.querySelector('#bcArea');
 if(area)area.insertAdjacentElement('afterend',el);
}
window.biocarePickLocation=()=>{
 const out=document.getElementById('bcLocationResult');
 if(!out)return;
 if(!navigator.geolocation){out.textContent='هذا الجهاز لا يدعم تحديد الموقع.';return}
 const revision=++locationRevision, owner=patientIdentity();
 const active=()=>out.isConnected&&locationRevision===revision&&(!owner||stillPatient(owner));
 out.textContent='جارٍ طلب إذن تحديد الموقع...';
 navigator.geolocation.getCurrentPosition(p=>{
  if(!active())return;
  const lat=p.coords.latitude,lon=p.coords.longitude;
  if(!Number.isFinite(lat)||!Number.isFinite(lon)){out.textContent='تعذر قراءة الموقع.';return}
  customerPosition={lat,lon,owner,form:out.closest('form')};
  const url=`https://www.google.com/maps?q=${encodeURIComponent(lat+','+lon)}`;
  out.innerHTML=`<p class="bc-location-help">تم تحديد الموقع بدقة تقريبية ${Math.round(p.coords.accuracy)} متر. راجع الدبوس قبل إرسال الطلب.</p><a href="${url}" target="_blank" rel="noopener noreferrer">عرض موقعي على الخريطة ↗</a> <button type="button" onclick="biocareClearLocation()">إزالة الموقع</button>`;
 },e=>{if(!active())return;customerPosition=null;out.textContent=e.code===1?'لم يتم السماح بالوصول للموقع. يمكنك إدخال العنوان يدويًا.':'تعذر تحديد الموقع. حاول مرة أخرى أو أدخل العنوان يدويًا.'},{enableHighAccuracy:true,timeout:15000,maximumAge:0});
};
window.biocareClearLocation=()=>{customerPosition=null;locationRevision++;const el=document.getElementById('bcLocationResult');if(el)el.textContent='لم يتم إرفاق موقع.'};
const oldRequest=window.biocareRequest;
if(typeof oldRequest==='function')window.biocareRequest=function(type){const r=oldRequest.apply(this,arguments);if(homeTypes.has(type))insertLocation();return r};
const oldSend=window.biocareSendRequest;
if(typeof oldSend==='function')window.biocareSendRequest=async function(e,type){
 if(!homeTypes.has(type))return oldSend.apply(this,arguments);
 e.preventDefault();
 const form=document.getElementById('biocareServiceForm');
 const area=document.getElementById('bcArea')?.value.trim();
 const date=document.getElementById('bcDate')?.value;
 const period=document.getElementById('bcPeriod')?.value;
 const phone=document.getElementById('bcPhone')?.value.trim();
 if(!area||!date||!(/^\+?[0-9\s-]{8,20}$/.test(phone||''))){alert('يرجى إدخال المنطقة والتاريخ ورقم جوال صحيح');return}
 const before=patientIdentity();
 const names={doctor:'طبيب عام منزلي',nursing:'تمريض منزلي',physio:'علاج طبيعي منزلي',labs:'تحاليل منزلية'};
 const dbTypes={doctor:'doctor',nursing:'nursing',physio:'physio',labs:'home_lab'};
 const btn=form?.querySelector('button[type="submit"],.primary');
 if(btn){btn.disabled=true;btn.textContent='جارٍ تسجيل الطلب...'}
 try{
   if(typeof initAuth!=='function')throw Error('تعذر تهيئة الحساب');
   await initAuth();
   const owner=before||patientIdentity();
   if(!stillPatient(owner)||!supabaseClient||!form?.isConnected)throw Error('LOGIN_REQUIRED');
   const pin=customerPosition?.form===form&&stillPatient(customerPosition.owner)?customerPosition:null;
   const params={
     p_service_type:dbTypes[type],
     p_service_name:names[type],
     p_area:area,
     p_requested_date:date,
     p_preferred_period:period,
     p_phone:phone,
     p_lat:pin?.lat??null,
     p_lon:pin?.lon??null
   };
   const {data,error}=await supabaseClient.rpc('care_create_home_request',params);
   if(!stillPatient(owner)||!form.isConnected)return;
   if(error)throw error;
   if(!data||typeof data!=='string')throw Error('لم يتم إرجاع رقم الطلب');
   customerPosition=null;locationRevision++;
   // The exact coordinate/contact is already submitted to the account-bound
   // backend. Do not put it in a third-party URL or message draft.
   const wa=`السلام عليكم، لدي طلب مسجل في بيوكير.\nرقم الطلب: ${data}\nأرجو متابعة حالة الطلب.`;
   const waUrl='https://wa.me/966567669779?text='+encodeURIComponent(wa);
   openModal(`<div class="bio-care-shell" data-private-patient><h2>✅ تم تسجيل طلب الزيارة</h2>
     <div class="bio-care-notice"><strong>رقم الطلب: ${esc(data)}</strong><p>الحالة: تم استلام الطلب</p></div>
     <p class="muted">يمكنك متابعة الطلب من «طلباتي». بعد إسناد فريق الزيارة وبدء مشاركة موقعه سيظهر زر التتبع على الخريطة.</p>
     <div class="bio-care-actions"><button class="primary" onclick="biocareMyOrders()">طلباتي</button><a class="secondary" style="display:inline-block;text-decoration:none;text-align:center;padding:11px 14px;border-radius:11px" href="${waUrl}" target="_blank" rel="noopener">متابعة رقم الطلب عبر واتساب (اختياري)</a></div></div>`);
 }catch(err){
   if(err?.message==='LOGIN_REQUIRED'||String(err?.message||'').includes('تسجيل الدخول')){
     alert('لتسجيل الزيارة وتتبع الفريق، سجّل الدخول إلى حسابك في بيوكير أولًا.');
   }else{
     if(form?.isConnected)alert('تعذر تسجيل طلب الزيارة. حاول مجددًا أو تواصل مع خدمة العملاء.');
   }
 }finally{
   if(btn){btn.disabled=false;btn.textContent='إرسال طلب التوفر'}
 }
};
// Read-only live location adapter. Must be served from secure authenticated backend;
// no public tracking links and no simulated provider coordinates.
window.biocareTrackTeam=async function(orderNumber){
 if(trackingTimer){clearInterval(trackingTimer);trackingTimer=null}
 const owner=patientIdentity();
 if(!owner){alert('سجّل الدخول لتتبع زيارة مرتبطة بحسابك.');return}
 const safe=esc(orderNumber);
 if(typeof window.BIOCARE_TEAM_LOCATION_PROVIDER?.getLocation!=='function'){
  openModal(`<div class="bio-care-shell" data-private-patient><h2>تتبع فريق الزيارة المنزلية</h2><p>الطلب: ${safe}</p><div class="bc-location-panel">التتبع غير متاح لهذا الطلب حاليًا.</div><button class="ghost" onclick="biocareMyOrders()">رجوع إلى طلباتي</button></div>`);
  return;
 }
 openModal(`<div class="bio-care-shell" data-private-patient><h2>موقع فريق الزيارة</h2><p>الطلب: ${safe}</p><div id="bcLiveTeamMap">جارٍ التحقق من توفر موقع الفريق...</div></div>`);
 const out=document.getElementById('bcLiveTeamMap');
 const active=()=>out?.isConnected&&stillPatient(owner);
 let timer=null,mapAllowed=false;
 async function refresh(){
  if(!active()){clearInterval(timer);if(trackingTimer===timer)trackingTimer=null;return}
  try{
   const p=await window.BIOCARE_TEAM_LOCATION_PROVIDER.getLocation(orderNumber);
   if(!active())return;
   if(!p||p.active!==true||!Number.isFinite(p.lat)||!Number.isFinite(p.lon)||Math.abs(p.lat)>90||Math.abs(p.lon)>180){
    out.textContent='لم يبدأ الفريق مشاركة موقعه بعد، أو انتهت الزيارة.';return;
   }
   if(!mapAllowed){
     out.innerHTML='<p class="bc-location-help">يعرض OpenStreetMap موقعًا تقريبيًا خارجيًا. لا تُحمّل الخريطة قبل موافقتك.</p><button type="button">عرض الخريطة التقريبية</button>';
     out.querySelector('button').onclick=()=>{if(active()){mapAllowed=true;refresh()}};
     return;
   }
   const lat=Number(p.lat.toFixed(3)),lon=Number(p.lon.toFixed(3));
   const url=`https://www.openstreetmap.org/export/embed.html?bbox=${lon-.008}%2C${lat-.008}%2C${lon+.008}%2C${lat+.008}&layer=mapnik&marker=${lat}%2C${lon}`;
   out.innerHTML=`<iframe class="bc-map-frame" title="موقع تقريبي لفريق الزيارة" loading="lazy" referrerpolicy="no-referrer" src="${url}"></iframe><p class="bc-location-help">آخر تحديث: ${esc(p.updated_at||'غير متوفر')} — الموقع تقريبي وقد يتأخر.</p>`;
  }catch(_){if(active())out.textContent='تعذر جلب موقع الفريق. حاول مجددًا.'}
 }
 await refresh();
 if(active()){timer=setInterval(refresh,30000);trackingTimer=timer}
};
})();
