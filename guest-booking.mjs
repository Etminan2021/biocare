import { offers, verifyGuestSelection, securePaymentUrl } from "./guest-checkout-contract.mjs";

const ENDPOINT="https://jlibhpavbqfeegsehekm.supabase.co/functions/v1/biocare-guest-checkout";
const form=document.getElementById("guest-form"),statusBox=document.getElementById("guest-status"),review=document.getElementById("guest-review"),quoteBox=document.getElementById("guest-quote"),totalBox=document.getElementById("guest-total"),proceed=document.getElementById("guest-continue");
const branch=document.getElementById("guest-branch"),day=document.getElementById("guest-day"),period=document.getElementById("guest-period"),nameInput=document.getElementById("guest-name"),phone=document.getElementById("guest-phone"),email=document.getElementById("guest-email"),customer=document.getElementById("guest-customer");
let ready=false,prices=new Map(),submitting=false;
const current=()=>Array.from(form.querySelectorAll('input[type="checkbox"]:checked'),x=>x.value);
const visitReady=()=>ready&&form.checkValidity()&&current().length>0;
const api=async(body,session="")=>{const r=await fetch(ENDPOINT,{method:"POST",redirect:"error",cache:"no-store",headers:{"Content-Type":"application/json",Accept:"application/json",...(session?{"x-biocare-guest-session":session}:{})},body:JSON.stringify(body)});const data=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(data.code||"UNAVAILABLE"),{code:data.code,data});return data};
const format=n=>new Intl.NumberFormat("ar-SA",{style:"currency",currency:"SAR"}).format(n);

for(const offer of offers){const label=document.createElement("label");label.className="card";const input=document.createElement("input");input.type="checkbox";input.value=offer.key;label.append(input," ",offer.name);form.querySelector(`[data-offers="${offer.type}"]`).append(label)}
function reset(){quoteBox.hidden=true;proceed.disabled=true;review.disabled=!visitReady()||submitting}
form.addEventListener("input",reset);
form.addEventListener("change",()=>{const friday=day.value&&new Date(day.value+"T12:00:00Z").getUTCDay()===5;for(const option of period.options)option.disabled=!!friday&&option.dataset.friday==="no";if(period.selectedOptions[0]?.disabled)period.value="";reset()});

async function load(){
  const x=await api({action:"readiness"});
  ready=x?.contract==="biocare-guest-v1"&&x?.checkout===true&&Array.isArray(x.branches)&&x.branches.length>0;
  if(!ready)throw new Error("UNAVAILABLE");
  for(const b of x.branches){if(/^[a-z0-9-]{2,50}$/.test(b.key)&&typeof b.name==="string")branch.append(new Option(b.name,b.key))}
  prices=new Map((x.offers||[]).filter(o=>typeof o.key==="string"&&Number.isFinite(o.price)).map(o=>[o.key,o.price]));
  day.min=x.minDate;day.max=x.maxDate;branch.disabled=day.disabled=period.disabled=false;
  statusBox.textContent="اختر الخدمات وبيانات الزيارة، ثم راجع المبلغ قبل الدفع.";reset();
}

form.addEventListener("submit",event=>{event.preventDefault();if(!visitReady())return;let keys;try{keys=verifyGuestSelection(current()).map(x=>x.key)}catch{return}const subtotal=keys.reduce((s,k)=>s+(prices.get(k)||0),0),vat=customer.value==="resident"?Math.round(subtotal*15)/100:0;totalBox.textContent=`الإجمالي: ${format(subtotal+vat)}${vat?` (شامل ضريبة ${format(vat)})`:""}`;quoteBox.hidden=false;proceed.disabled=false;statusBox.textContent="راجع المبلغ ثم تابع إلى PayTabs لإتمام الدفع."});

proceed.addEventListener("click",async()=>{
  if(submitting||!visitReady())return;submitting=true;proceed.disabled=review.disabled=true;statusBox.textContent="جارٍ إنشاء الحجز وصفحة الدفع الآمنة…";
  try{
    const x=await api({action:"checkout",request_id:crypto.randomUUID(),item_keys:verifyGuestSelection(current()).map(o=>o.key),full_name:nameInput.value,phone:phone.value,email:email.value,customer_type:customer.value,branch:branch.value,day:day.value,period:period.value});
    const payment=securePaymentUrl(x.payment_url);sessionStorage.setItem("biocare_guest_session",x.session_token);sessionStorage.setItem("biocare_guest_booking",x.booking_number);location.assign(payment);
  }catch(e){statusBox.textContent=e.code==="RATE_LIMITED"?"تم بلوغ الحد المؤقت للمحاولات. تواصل معنا على 920001613.":"تعذر بدء الدفع ولم يتم خصم أي مبلغ. حاول مرة أخرى أو تواصل معنا.";submitting=false;reset()}
});

async function paymentReturn(){
  const params=new URLSearchParams(location.search);if(params.get("payment")!=="return")return;
  const booking=params.get("booking")||sessionStorage.getItem("biocare_guest_booking"),session=sessionStorage.getItem("biocare_guest_session");
  if(!booking||!session){statusBox.textContent="تعذر التحقق من العملية في هذا المتصفح. تواصل معنا مع مرجع الدفع.";return}
  form.hidden=true;quoteBox.hidden=true;statusBox.textContent="جارٍ التحقق من نتيجة الدفع…";
  for(let i=0;i<8;i++){
    try{const x=await api({action:"status",booking_number:booking},session);if(x.status==="paid"){statusBox.textContent=`تم الدفع وتأكيد الحجز رقم ${x.booking_number}. سيظهر الآن لدى الاستقبال.`;sessionStorage.removeItem("biocare_guest_session");return}if(["failed","cancelled","expired"].includes(x.status)){statusBox.textContent=`لم يكتمل الدفع للحجز ${x.booking_number}. لم يتم تأكيد الموعد.`;return}}catch{}
    await new Promise(r=>setTimeout(r,1500));
  }
  statusBox.textContent=`عملية الدفع قيد التحقق للحجز ${booking}. لا تعِد الدفع؛ حدّث الصفحة بعد قليل أو اتصل على 920001613.`;
}

load().then(paymentReturn).catch(()=>{statusBox.textContent="الحجز الإلكتروني غير متاح مؤقتًا. لم يبدأ أي دفع.";review.disabled=true});
