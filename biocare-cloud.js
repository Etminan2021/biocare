/* Biocare cloud adapter: read-only patient orders and notifications.
   Never use service_role keys or persist clinical records in the browser. */
(()=>{'use strict';
const E=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statusNames={received:'تم استلام الطلب',confirmed:'تم تأكيد الطلب',assigned:'تم تعيين المختص',en_route:'المختص في الطريق',arrived:'وصل المختص إلى الموقع',sample_collected:'تم جمع العينة',processing:'جاري تنفيذ الخدمة',review:'قيد المراجعة والاعتماد',completed:'اكتملت الخدمة',ready:'النتيجة جاهزة',cancelled:'تم إلغاء الطلب'};
const homeTypes=new Set(['home_lab','doctor','nursing','physio']);
const statusLabel=o=>o.status==='processing'&&homeTypes.has(o.service_type)?'بدأت الزيارة / الخدمة':o.status==='completed'&&homeTypes.has(o.service_type)?'اكتملت الزيارة':(statusNames[o.status]||o.status);
const resultReport=o=>Array.isArray(o?.care_result_reports)?(o.care_result_reports[0]||null):(o?.care_result_reports||null);
const legacyResultButton=o=>{const r=resultReport(o);if(!r?.report_url||!['ready','published'].includes(r.status))return '';try{const u=new URL(r.report_url,location.origin);if(u.protocol!=='https:')return '';return `<a class="primary bc-report-btn" href="${E(u.href)}" target="_blank" rel="noopener noreferrer">فتح التقرير الذكي</a>`}catch(_){return ''}};
const getClient=async()=>{if(typeof initAuth!=='function')throw Error('تعذر تهيئة الحساب');await initAuth();if(!authUser)throw Error('يرجى تسجيل الدخول أولاً');return supabaseClient};
// Legacy compatibility can be disabled only after the old link cohort is migrated.
const resultButton=o=>{
 const older=window.BIOCARE_PRIVATE_RESULTS_ONLY===true?'':legacyResultButton(o);
 if(older)return older;
 if(!['ready','completed'].includes(o.status)||!o.order_number)return '';
 return '<button type="button" class="primary bc-report-btn bc-private-report" onclick="biocareOpenPrivateReport(this)">عرض التقرير المعتمد</button>';
};
const reportHtml=r=>'<div class="bio-care-shell" data-private-clinical-report><h2>التقرير المعتمد</h2><p>'+E(r.patientName)+' · '+E(r.branch)+'</p><p>صدور التقرير: '+E(r.issuedAt)+'</p><p>الاعتماد: '+E(r.reviewerSignedAt)+'</p><p>'+E(r.summary)+'</p>'+
 (Array.isArray(r.markers)?r.markers.map(m=>'<div class="bio-care-notice"><strong>'+E(m.name)+'</strong><p>'+E(m.value)+' '+E(m.unit)+'</p><p>'+E(m.flag)+'</p><p>'+E(m.explanation)+'</p></div>').join(''):'')+'</div>';
window.biocareOpenPrivateReport=async button=>{
 const card=button?.closest('[data-order]'), booking=card?.dataset.order;
 if(!booking||button.disabled)return;
 const accessUser=()=>typeof authUser!=='undefined'?authUser?.id:null;
 card.querySelector('.bc-report-feedback')?.remove();
 const state=document.createElement('p');state.className='bc-report-feedback';state.setAttribute('role','status');state.textContent='جارٍ التحقق من التقرير...';
 button.disabled=true;button.after(state);
 try{
   const db=await getClient();
   const signedIn=accessUser();
   const {data,error}=await db.functions.invoke('private-patient-report',{body:{bookingId:booking}});
   // Never show a response after the modal or authenticated patient changes.
   if(!card.isConnected||!signedIn||accessUser()!==signedIn)return;
   if(error||data?.ok!==true||!data.report){state.textContent='التقرير غير متاح للعرض الآن.';return}
   state.remove();
   openModal(reportHtml(data.report));
   const pane=document.querySelector('[data-private-clinical-report]');
   if(pane)setTimeout(()=>{if(pane.isConnected)closeModal()},5*60*1000);
 }catch(err){if(card.isConnected)state.textContent=err.message==='يرجى تسجيل الدخول أولاً'?err.message:'تعذر فتح التقرير. حاول مرة أخرى.'}
 finally{button.disabled=false;if(!card.isConnected)state.remove()}
};
const liveVisitButton=o=>homeTypes.has(o.service_type)&&['assigned','en_route','arrived','processing'].includes(o.status)
 ?`<button type="button" class="bc-map-btn" onclick="biocareTrackTeam(this.closest('[data-order]').dataset.order)">تتبع فريق الزيارة</button>`:'';
const statusCard=o=>`<div class="bio-care-notice" data-order="${E(o.order_number)}"><strong>${E(o.order_number)}</strong><p>${E(o.service_name||o.service_type)} — <span class="bc-order-status">${E(statusLabel(o))}</span></p><small class="bc-order-updated">آخر تحديث: ${E(new Date(o.updated_at).toLocaleString('ar-SA'))}</small>${resultButton(o)}${liveVisitButton(o)}</div>`;
const orderColumns='order_number,service_type,service_name,status,updated_at,care_result_reports(report_url,status,published_at)';
const ownedContext=async()=>{
 const before=patientIdentity(), db=await getClient();
 const owner=before||patientIdentity();
 if(!stillPatient(owner))throw Error('يرجى تسجيل الدخول أولاً');
 return {db,owner};
};
const openPatientModal=(title,id,tip='')=>{
 openModal(`<div class="bio-care-shell" data-private-patient><h2>${E(title)}</h2><div id="${id}" role="status">جارٍ التحميل...</div>${tip?'<p class="muted">'+E(tip)+'</p>':''}</div>`);
 return document.getElementById(id);
};
const currentTarget=(element,owner)=>element?.isConnected&&(!owner||stillPatient(owner));
const patientFailure=(el,owner,error,fallback)=>{
 if(currentTarget(el,owner))el.textContent=error.message==='يرجى تسجيل الدخول أولاً'?error.message:fallback;
};

const branchesForAppointments={
 'jazan-airport':'جازان – طريق الأمير سلطان (المطار)','abu-arish':'أبو عريش','sabya-king-fahd':'صبيا – طريق الملك فهد',
 'sabya-king-abdullah':'صبيا – طريق الملك عبدالله (بجوار الطيري)','addayer':'الداير',
};
const labAppointment=(row,owner)=>{
 // Do not show generic request records as appointments, or unknown owners if
 // an API schema or permissions change. Mark requested slots as unconfirmed.
 if(row?.patient_id!==owner.id||!['lab','home_lab'].includes(row.service_type))return '';
 const d=Array.isArray(row.care_lab_booking_details)?row.care_lab_booking_details[0]:row.care_lab_booking_details;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(d?.requested_date||''))return '';
 const branch=row.service_type==='home_lab'?'زيارة منزلية':(branchesForAppointments[d.branch_key]||'فرع المختبر');
 const when=typeof d.preferred_period==='string'?d.preferred_period:'';
 return `<article class="bio-care-notice"><strong>${E(row.order_number)}</strong><p>${E(branch)} · ${E(statusLabel(row))}</p><p>التاريخ المطلوب: <time datetime="${E(d.requested_date)}">${E(d.requested_date)}</time>${when?' · '+E(when):''}</p></article>`;
};
window.showAppointments=async()=>{
 const el=openPatientModal('مواعيدي المخبرية','bcAppointments','المعروض هو الموعد المطلوب وحالة طلبه. لتغيير موعد مؤكد أو إلغائه تواصل مع خدمة العملاء.');
 let owner=patientIdentity();
 try{
  const ctx=await ownedContext();owner=ctx.owner;
  if(!currentTarget(el,owner))return;
  const {data,error}=await ctx.db.from('care_orders')
    .select('patient_id,order_number,service_type,status,care_lab_booking_details!inner(branch_key,requested_date,preferred_period)')
    .eq('patient_id',owner.id).in('service_type',['lab','home_lab']).order('created_at',{ascending:false}).limit(50);
  if(!currentTarget(el,owner))return;
  if(error)throw error;
  const cards=(data||[]).map(row=>labAppointment(row,owner)).filter(Boolean);
  el.innerHTML=cards.length?cards.join(''):'<p class="muted">لا توجد مواعيد مخبرية مسجلة في حسابك.</p>';
 }catch(error){patientFailure(el,owner,error,'تعذر تحميل مواعيدك الآن. حاول مرة أخرى.')}
};

let bcOrdersRefreshTimer=null;
async function refreshVisibleOrders(el,owner,timer){
 if(!currentTarget(el,owner)){clearInterval(timer);if(bcOrdersRefreshTimer===timer)bcOrdersRefreshTimer=null;return}
 try{
  const {db}=await ownedContext();if(!currentTarget(el,owner))return;
  const {data,error}=await db.from('care_orders').select(orderColumns).eq('patient_id',owner.id).order('created_at',{ascending:false}).limit(30);
  if(error||!currentTarget(el,owner))return;
  for(const o of data||[]){
   const card=[...el.querySelectorAll('[data-order]')].find(x=>x.dataset.order===o.order_number);if(!card)continue;
   const s=card.querySelector('.bc-order-status'),u=card.querySelector('.bc-order-updated');if(s)s.textContent=statusLabel(o);if(u)u.textContent='آخر تحديث: '+new Date(o.updated_at).toLocaleString('ar-SA');
   const existing=card.querySelector('.bc-report-btn');if(existing?.classList.contains('bc-private-report')&&!['ready','completed'].includes(o.status))existing.remove();if(!existing){const report=resultButton(o);if(report)card.insertAdjacentHTML('beforeend',report)}
   const existingMap=card.querySelector('.bc-map-btn'),nextMap=liveVisitButton(o);
   if(existingMap&&!nextMap)existingMap.remove();
   else if(!existingMap&&nextMap)card.insertAdjacentHTML('beforeend',nextMap);
  }
 }catch(_){}
}

window.BIOCARE_ORDER_PROVIDER={async getOrder(number){
 const {db,owner}=await ownedContext();
 const {data,error}=await db.from('care_orders').select(orderColumns).eq('patient_id',owner.id).eq('order_number',number).maybeSingle();
 if(error)throw error;if(!data||!stillPatient(owner))return null;
 return {number:data.order_number,type:data.service_type,status:data.status,updated_at:data.updated_at,service_name:data.service_name,care_result_reports:data.care_result_reports,cloud:true};
}};
window.biocareLookup=async e=>{
 e.preventDefault();const el=document.getElementById('bcTrackingResult');const number=document.getElementById('bcOrder')?.value.trim();if(!el||!number)return;
 el.closest('.bio-care-shell')?.setAttribute('data-private-patient','');
 const owner=patientIdentity();el.textContent='جارٍ الاستعلام...';
 try{
  const o=await window.BIOCARE_ORDER_PROVIDER.getOrder(number);
  if(!currentTarget(el,owner))return;
  el.innerHTML=o?statusCard({order_number:o.number,service_type:o.type,service_name:o.service_name,status:o.status,updated_at:o.updated_at,care_result_reports:o.care_result_reports}):'<div class="bio-care-notice">لا يوجد طلب مرتبط بحسابك بهذا الرقم.</div>';
 }catch(error){patientFailure(el,owner,error,'تعذر الاستعلام. حاول مرة أخرى.')}
};
window.biocareMyOrders=async()=>{
 if(bcOrdersRefreshTimer){clearInterval(bcOrdersRefreshTimer);bcOrdersRefreshTimer=null}
 const el=openPatientModal('طلباتي','bcCloudOrders','يتم تحديث حالة الطلب تلقائيًا أثناء فتح هذه الصفحة.');
 let owner=patientIdentity();
 try{
  const ctx=await ownedContext();owner=ctx.owner;if(!currentTarget(el,owner))return;
  const {data,error}=await ctx.db.from('care_orders').select(orderColumns).eq('patient_id',owner.id).order('created_at',{ascending:false}).limit(30);
  if(!currentTarget(el,owner))return;if(error)throw error;
  el.innerHTML=data?.length?data.map(statusCard).join(''):'<p class="muted">لا توجد طلبات مرتبطة بحسابك بعد. الطلبات المرسلة عبر واتساب لا تظهر إلا بعد تسجيلها في النظام.</p>';
  const timer=setInterval(()=>refreshVisibleOrders(el,owner,timer),10000);bcOrdersRefreshTimer=timer;
 }catch(error){patientFailure(el,owner,error,'تعذر تحميل الطلبات. حاول مرة أخرى.')}
};
window.showNotifications=async()=>{
 const el=openPatientModal('الإشعارات','bcCloudNotifications','يعرض هذا القسم إشعارات حسابك داخل التطبيق. وصول إشعارات الجوال يتطلب إذن المتصفح وإعداد الإرسال لدى بيوكير.');
 el.insertAdjacentHTML('afterend','<div class="bio-care-actions"><button class="secondary" onclick="biocareEnablePush()">تفعيل إشعارات الجوال</button><button class="ghost" onclick="biocareMyOrders()">طلباتي</button></div>');
 let owner=patientIdentity();
 try{
  const ctx=await ownedContext();owner=ctx.owner;if(!currentTarget(el,owner))return;
  const {data,error}=await ctx.db.from('care_notifications').select('id,title,body,created_at').eq('patient_id',owner.id).order('created_at',{ascending:false}).limit(30);
  if(!currentTarget(el,owner))return;if(error)throw error;
  el.innerHTML=data?.length?data.map(n=>`<div class="bio-care-notice"><strong>${E(n.title)}</strong><p>${E(n.body)}</p><small>${E(new Date(n.created_at).toLocaleString('ar-SA'))}</small></div>`).join(''):'<p class="muted">لا توجد إشعارات حتى الآن.</p>';
 }catch(error){patientFailure(el,owner,error,'تعذر تحميل الإشعارات. حاول مرة أخرى.')}
};
const b64ToBytes=s=>{const b=atob((s+'='.repeat((4-s.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(b,c=>c.charCodeAt(0))};
window.biocareEnablePush=async()=>{try{const {db,owner}=await ownedContext();if(!('serviceWorker'in navigator)||!('PushManager'in window))throw Error('المتصفح لا يدعم الإشعارات الفورية.');const vapid=window.BIOCARE_VAPID_PUBLIC_KEY;if(!vapid)throw Error('لم يُضبط مفتاح إشعارات Web Push على الخادم بعد.');const permission=await Notification.requestPermission();if(!stillPatient(owner))return;if(permission!=='granted')throw Error('لم يتم منح إذن الإشعارات.');const registration=await navigator.serviceWorker.ready;if(!stillPatient(owner))return;const sub=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64ToBytes(vapid)});if(!stillPatient(owner))return;const json=sub.toJSON();const {error}=await db.from('care_push_subscriptions').upsert({user_id:owner.id,endpoint:json.endpoint,p256dh:json.keys.p256dh,auth_key:json.keys.auth},{onConflict:'endpoint'});if(!stillPatient(owner))return;if(error)throw error;alert('تم تسجيل جهازك لاستقبال الإشعارات. يبدأ وصولها بعد تفعيل خادم الإرسال.')}catch(e){alert(e.message||'تعذر تفعيل الإشعارات')}};

// Authenticated patient request creation. RPC assigns identity and tracking number server-side.
window.biocareCreateOrder=async function(type,name){
  const {db,owner}=await ownedContext();
  const {data,error}=await db.rpc('care_create_request',{p_service_type:type,p_service_name:name});
  if(!stillPatient(owner))return null;
  if(error)throw Error('تعذر تسجيل الطلب. حاول مجددًا أو تواصل مع خدمة العملاء.');
  if(!data||typeof data!=='string')throw Error('لم يتم إرجاع رقم الطلب.');
  return data;
};
window.biocareCreateCartOrder=async function(){
  const btn=document.getElementById('bcSaveCartOrder');if(btn){btn.disabled=true;btn.textContent='جارٍ تسجيل الطلب...'}
  try{
    if(!selected.length)throw Error('السلة فارغة. أضف تحاليل أو باقات أولًا.');
    // No clinical details or cart contents are transmitted or saved by this first-phase request.
    const number=await window.biocareCreateOrder('lab','طلب تحاليل مخبرية — تأكيد التفاصيل مع المختبر');
    if(!number)return;
    openModal(`<div class="bio-care-shell" data-private-patient><h2>تم تسجيل طلب مبدئي</h2><p>رقم طلبك: <strong>${E(number)}</strong></p><div class="bio-care-notice">الحالة: تم استلام الطلب. لم يتم تأكيد التحاليل أو الموعد أو السعر بعد. لإرسال محتويات السلة إلى المختبر استخدم زر واتساب الموجود في السلة.</div><button class="primary" onclick="biocareMyOrders()">عرض طلباتي</button></div>`);
  }catch(e){alert(e.message||'تعذر تسجيل الطلب')}finally{if(btn){btn.disabled=false;btn.textContent='إنشاء طلب برقم تتبع'}}
};
const oldBooking=booking;
booking=function(){const html=oldBooking();return html.replace('</section>',`<div class="card"><h3>تتبع طلب التحاليل</h3><p class="muted">يمكنك إنشاء طلب مبدئي مرتبط بحسابك، ثم إرسال تفاصيل التحاليل إلى المختبر عبر واتساب لتأكيدها.</p><button id="bcSaveCartOrder" class="primary" onclick="biocareCreateCartOrder()">إنشاء طلب برقم تتبع</button></div></section>`)};
const oldSend=window.biocareSendRequest;
window.biocareSendRequest=async function(e,type){
 e.preventDefault();
 const names={doctor:'طبيب عام منزلي',nursing:'تمريض منزلي',physio:'علاج طبيعي منزلي',labs:'تحاليل منزلية'};
 if(!names[type])return;
 const area=document.getElementById('bcArea')?.value.trim(),date=document.getElementById('bcDate')?.value,period=document.getElementById('bcPeriod')?.value,phone=document.getElementById('bcPhone')?.value.trim();
 if(!area||!date||!/^[+0-9\s-]{8,20}$/.test(phone)){alert('يرجى تعبئة المنطقة والتاريخ ورقم التواصل بشكل صحيح');return}
 const btn=document.querySelector('#biocareServiceForm button.primary');if(btn)btn.disabled=true;
 const initial=patientIdentity();
 try{
  const number=await window.biocareCreateOrder(type==='labs'?'home_lab':type,names[type]);
  const owner=initial||patientIdentity();if(!number||!stillPatient(owner))return;
  const message=`السلام عليكم، تم إنشاء طلب مبدئي في بيوكير رقم ${number} لخدمة ${names[type]}.\nالمنطقة: ${area}\nالتاريخ المفضل: ${date}\nالوقت: ${period}\nرقم التواصل: ${phone}\nأرجو تأكيد التوفر والسعر والموعد.`;
  openModal(`<div class="bio-care-shell" data-private-patient><h2>تم تسجيل الطلب المبدئي</h2><p>رقم التتبع: <strong>${E(number)}</strong></p><div class="bio-care-notice">لم يتم تأكيد الحجز بعد. أرسل التفاصيل إلى خدمة العملاء لتأكيد التوفر.</div><button class="primary" onclick="biocareSendWhatsAppDraft()">إرسال التفاصيل عبر واتساب</button><button class="secondary" onclick="biocareMyOrders()">تتبع الطلب</button></div>`);
  window.biocareSendWhatsAppDraft=()=>{if(stillPatient(owner))window.open('https://wa.me/966567669779?text='+encodeURIComponent(message),'_blank','noopener')};
 }catch(err){alert(err.message||'تعذر تسجيل الطلب')}finally{if(btn)btn.disabled=false}
};

const oldTrack=window.biocareTrack;window.biocareTrack=()=>{oldTrack();const form=document.querySelector('#bcOrder')?.closest('form');if(form){const b=document.createElement('button');b.className='secondary';b.type='button';b.textContent='عرض جميع طلباتي';b.onclick=window.biocareMyOrders;form.after(b)}};
const oldHome=home;home=function(){return oldHome()+`<section class="section"><div class="section-head"><h2>حسابي وخدماتي</h2></div><div class="bio-care-entry"><button class="bio-care-tile" onclick="biocareMyOrders()"><span class="emoji">📋</span><strong>طلباتي</strong><small>متابعة الطلبات المرتبطة بحسابك</small></button><button class="bio-care-tile" onclick="showNotifications()"><span class="emoji">🔔</span><strong>الإشعارات</strong><small>تنبيهات النتائج والمواعيد</small></button></div></section>`};
const m=document.getElementById('drawerMenu');if(m){const d=document.createElement('div');d.className='drawer-group';d.innerHTML='<div class="drawer-title">حسابي</div><button class="drawer-item" onclick="closeDrawer();biocareMyOrders()">📋 طلباتي</button><button class="drawer-item" onclick="closeDrawer();showNotifications()">🔔 الإشعارات</button>';m.appendChild(d)}
if(typeof render==='function')render();
})();
