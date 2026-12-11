import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

type Rec = Record<string, unknown>;
const ORIGIN="https://biocaredx.com";
const CATALOG="https://raw.githubusercontent.com/Etminan2021/biocare/main/catalog.js";
const PAYTABS_HOSTS=new Set(["secure.paytabs.sa","secure.paytabs.com"]);
const allowed=new Set(["package:P009","package:P011","package:P015","package:P001","package:P002","test:CBC","test:Vitamin D","test:Vitamin B12","test:Ferritin","test:HbA1C","test:FBS","test:TSH","test:Cholesterol Total","test:Cholesterol LDL","test:Triglycerides"]);
let cache:{until:number,items:Map<string,{type:string,ref:string,name:string,price:number}>}|null=null;

const cors=(origin:string|null)=>origin===ORIGIN?{"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"content-type,x-biocare-guest-session","Access-Control-Allow-Methods":"POST,OPTIONS","Access-Control-Max-Age":"600","Vary":"Origin"}:{};
const reply=(req:Request,body:Rec,status=200)=>Response.json(body,{status,headers:{...cors(req.headers.get("origin")),"Cache-Control":"no-store"}});
const rec=(x:unknown):Rec|null=>x&&typeof x==="object"&&!Array.isArray(x)?x as Rec:null;
const text=(x:unknown)=>typeof x==="string"&&x.trim()?x.trim():null;
const money=(x:unknown)=>{const n=typeof x==="number"?x:Number(x);return Number.isFinite(n)&&n>0?Math.round(n*100)/100:null};
const hex=(b:Uint8Array)=>[...b].map(x=>x.toString(16).padStart(2,"0")).join("");
const hash=async(s:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))));
const token=()=>{const b=new Uint8Array(32);crypto.getRandomValues(b);return btoa(String.fromCharCode(...b)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","")};
const safeEqual=(a:string,b:string)=>{if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0};
const normalizePhone=(v:unknown)=>{let p=String(v??"").replace(/\D/g,"");if(p.startsWith("05"))p="966"+p.slice(1);else if(p.startsWith("5")&&p.length===9)p="966"+p;return /^9665\d{8}$/.test(p)?p:null};
const isoDay=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Riyadh",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const addDays=(s:string,n:number)=>{const d=new Date(s+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};

async function catalog(){
  if(cache&&cache.until>Date.now())return cache.items;
  const r=await fetch(CATALOG,{redirect:"error",headers:{Accept:"text/plain"}});if(!r.ok)throw new Error("catalog");
  const js=await r.text(),m=js.match(/const b64="([^"]+)"/);if(!m)throw new Error("catalog");
  const bytes=Uint8Array.from(atob(m[1]),c=>c.charCodeAt(0));
  const raw=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  const data=rec(JSON.parse(raw));if(!data)throw new Error("catalog");
  const map=new Map<string,{type:string,ref:string,name:string,price:number}>();
  for(const [type,list,idField] of [["test",data.tests,"code"],["package",data.packages,"id"]] as const){
    if(!Array.isArray(list))continue;
    for(const x of list){const row=rec(x),ref=row&&text(row[idField]),name=row&&text(row.name),price=row&&money(row.price);if(ref&&name&&price&&allowed.has(type+":"+ref))map.set(type+":"+ref,{type,ref,name,price});}
  }
  if(map.size!==allowed.size)throw new Error("catalog_incomplete");cache={until:Date.now()+300000,items:map};return map;
}
function providerConfig(){
  const key=Deno.env.get("PAYTABS_BIOCAREDX_LIVE_SERVER_KEY")?.trim();
  const profile=Number(Deno.env.get("PAYTABS_PROFILE_ID")?.trim()||"115900");
  const base=Deno.env.get("PAYTABS_BASE_URL")?.trim()||"https://secure.paytabs.sa/";
  let u:URL;try{u=new URL(base)}catch{return null}
  if(!key||!Number.isSafeInteger(profile)||profile<1||u.protocol!=="https:"||!PAYTABS_HOSTS.has(u.hostname))return null;
  return {key,profile,create:new URL("/payment/request",u.origin),query:new URL("/payment/query",u.origin)};
}
async function verifySignature(raw:Uint8Array,sig:string,key:string){
  if(!/^[a-f0-9]{64}$/i.test(sig))return false;
  const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return safeEqual(hex(new Uint8Array(await crypto.subtle.sign("HMAC",k,raw))),sig.toLowerCase());
}
async function verifiedTransaction(config:NonNullable<ReturnType<typeof providerConfig>>,tranRef:string){
  const r=await fetch(config.query,{method:"POST",redirect:"error",headers:{Authorization:config.key,"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({profile_id:config.profile,tran_ref:tranRef})});
  const body=rec(await r.json().catch(()=>null));if(!r.ok||!body)throw new Error("provider_query");return body;
}

Deno.serve(async(req:Request)=>{
  const origin=req.headers.get("origin");
  if(req.method==="OPTIONS")return origin===ORIGIN?new Response(null,{status:204,headers:cors(origin)}):new Response(null,{status:403});
  const url=new URL(req.url),callback=url.searchParams.get("callback")==="paytabs";
  if(!callback&&origin!==ORIGIN)return reply(req,{code:"ORIGIN_NOT_ALLOWED"},403);
  if(req.method!=="POST")return reply(req,{code:"METHOD_NOT_ALLOWED"},405);
  const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),dburl=Deno.env.get("SUPABASE_URL"),provider=providerConfig();
  if(!service||!dburl||!provider)return reply(req,{code:"CONFIG_ERROR"},503);
  const db=createClient(dburl,service,{auth:{persistSession:false,autoRefreshToken:false}});

  if(callback){
    const raw=new Uint8Array(await req.arrayBuffer());if(!raw.length||raw.length>131072)return reply(req,{code:"INVALID_CALLBACK"},400);
    const sig=req.headers.get("signature")||"";if(!await verifySignature(raw,sig,provider.key))return reply(req,{code:"INVALID_SIGNATURE"},401);
    const body=rec(JSON.parse(new TextDecoder().decode(raw))),cart=text(body?.cart_id),tran=text(body?.tran_ref);
    if(!cart||!tran||!/^BCG-[A-F0-9]{24}$/.test(cart))return reply(req,{code:"INVALID_CALLBACK"},400);
    const {data:booking}=await db.from("care_guest_bookings").select("id,cart_id,tran_ref,total,currency,status").eq("cart_id",cart).maybeSingle();
    if(!booking||booking.tran_ref&&booking.tran_ref!==tran)return reply(req,{code:"PAYMENT_NOT_FOUND"},404);
    const q=await verifiedTransaction(provider,tran),result=rec(q.payment_result),amount=money(q.cart_amount),response=text(result?.response_status)?.toUpperCase();
    if(text(q.tran_ref)!==tran||text(q.cart_id)!==cart||text(q.cart_currency)?.toUpperCase()!=="SAR"||String(q.profile_id)!==String(provider.profile)||amount!==money(booking.total)||!response)return reply(req,{code:"VERIFICATION_MISMATCH"},409);
    const status=response==="A"?"paid":response==="V"?"cancelled":["D","E","X"].includes(response)?"failed":"pending_payment";
    await db.from("care_guest_bookings").update({status,tran_ref:tran,response_status:response,response_code:text(result?.response_code),response_message:text(result?.response_message),payment_method:text(rec(q.payment_info)?.payment_method)||text(rec(q.payment_info)?.card_scheme),paid_at:status==="paid"?new Date().toISOString():null,updated_at:new Date().toISOString()}).eq("id",booking.id).neq("status","paid");
    return reply(req,{ok:true,status});
  }

  let body:Rec;try{body=rec(await req.json())!;if(!body)throw 0}catch{return reply(req,{code:"INVALID_REQUEST"},400)}
  const action=text(body.action);
  if(action==="readiness"){
    const [{data:branches},items]=await Promise.all([db.rpc("care_public_branches"),catalog()]);
    return reply(req,{contract:"biocare-guest-v1",checkout:true,minDate:isoDay(),maxDate:addDays(isoDay(),60),branches:(branches||[]).map((x:any)=>({key:x.branch_key,name:x.name})),offers:[...items.entries()].map(([key,x])=>({key,name:x.name,price:x.price,type:x.type}))});
  }
  if(action==="status"){
    const booking=text(body.booking_number)?.toUpperCase(),browserToken=req.headers.get("x-biocare-guest-session")||"";
    if(!booking||!/^BCG-[A-F0-9]{12}$/.test(booking)||browserToken.length<40)return reply(req,{code:"INVALID_STATUS_REQUEST"},400);
    const {data:x}=await db.from("care_guest_bookings").select("booking_number,status,total,currency,requested_date,preferred_period,branch_key,session_hash").eq("booking_number",booking).maybeSingle();
    if(!x||!safeEqual(await hash(browserToken),x.session_hash))return reply(req,{code:"NOT_FOUND"},404);
    return reply(req,{booking_number:x.booking_number,status:x.status,total:x.total,currency:x.currency,requested_date:x.requested_date,preferred_period:x.preferred_period,branch_key:x.branch_key});
  }
  if(action!=="checkout")return reply(req,{code:"INVALID_ACTION"},400);

  const requestId=text(body.request_id),name=text(body.full_name),phone=normalizePhone(body.phone),email=text(body.email),customer=text(body.customer_type),branch=text(body.branch),day=text(body.day),period=text(body.period);
  const keys=Array.isArray(body.item_keys)?body.item_keys.filter(x=>typeof x==="string") as string[]:[];
  if(!requestId||!/^[0-9a-f-]{36}$/i.test(requestId)||!name||name.length>120||!phone||email&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)||!['saudi','resident'].includes(customer||"")||!branch||!day||day<isoDay()||day>addDays(isoDay(),60)||!['08:00-12:00','12:00-16:00','16:00-20:00','20:00-23:00'].includes(period||"")||!keys.length||keys.length>15||new Set(keys).size!==keys.length||keys.some(x=>!allowed.has(x)))return reply(req,{code:"INVALID_BOOKING"},400);
  if(new Date(day+"T12:00:00Z").getUTCDay()===5&&['08:00-12:00','12:00-16:00'].includes(period!))return reply(req,{code:"BRANCH_CLOSED"},409);
  const {data:openBranches}=await db.rpc("care_public_branches");if(!Array.isArray(openBranches)||!openBranches.some((x:any)=>x.branch_key===branch))return reply(req,{code:"INVALID_BRANCH"},400);
  const ip=req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"";const ipHash=ip?await hash(ip):null;
  const since=new Date(Date.now()-86400000).toISOString();
  const [{count:phoneCount},{count:ipCount}]=await Promise.all([db.from("care_guest_bookings").select("id",{count:"exact",head:true}).eq("phone",phone).gte("created_at",since),ipHash?db.from("care_guest_bookings").select("id",{count:"exact",head:true}).eq("request_ip_hash",ipHash).gte("created_at",since):Promise.resolve({count:0})]);
  if((phoneCount||0)>=5||(ipCount||0)>=20)return reply(req,{code:"RATE_LIMITED"},429);
  const {data:existing}=await db.from("care_guest_bookings").select("booking_number,status,total,currency,payment_url,session_hash").eq("request_id",requestId).maybeSingle();
  if(existing)return reply(req,{code:"REQUEST_ALREADY_USED",booking_number:existing.booking_number,status:existing.status,total:existing.total,currency:existing.currency},409);
  const items=await catalog();let subtotal=0;const chosen=[] as Array<{type:string,ref:string,name:string,price:number}>;
  for(const key of keys){const x=items.get(key);if(!x)return reply(req,{code:"ITEM_UNAVAILABLE"},409);chosen.push(x);subtotal=Math.round((subtotal+x.price)*100)/100;}
  const vat=customer==="resident"?Math.round(subtotal*15)/100:0,total=Math.round((subtotal+vat)*100)/100;
  const browserToken=token(),sessionHash=await hash(browserToken),bookingNumber="BCG-"+crypto.randomUUID().replaceAll("-","").slice(0,12).toUpperCase(),cartId="BCG-"+crypto.randomUUID().replaceAll("-","").slice(0,24).toUpperCase();
  const {data:created,error:createError}=await db.from("care_guest_bookings").insert({booking_number:bookingNumber,request_id:requestId,session_hash:sessionHash,request_ip_hash:ipHash,full_name:name,phone,email:email||null,customer_type:customer,branch_key:branch,requested_date:day,preferred_period:period,subtotal,vat,total,cart_id:cartId}).select("id").single();
  if(createError||!created)return reply(req,{code:"BOOKING_CREATE_FAILED"},500);
  const {error:itemError}=await db.from("care_guest_booking_items").insert(chosen.map(x=>({booking_id:created.id,item_type:x.type,item_ref:x.ref,item_name:x.name,price_snapshot:x.price})));
  if(itemError){await db.from("care_guest_bookings").update({status:"failed",response_message:"Item snapshot failed"}).eq("id",created.id);return reply(req,{code:"BOOKING_CREATE_FAILED"},500)}
  const payload:Rec={profile_id:provider.profile,tran_type:"sale",tran_class:"ecom",cart_id:cartId,cart_currency:"SAR",cart_amount:total,cart_description:`Biocare guest ${bookingNumber} - ${chosen.length} item(s)`.slice(0,120),paypage_lang:"ar",return:`${ORIGIN}/guest-booking.html?payment=return&booking=${bookingNumber}`,callback:`${dburl}/functions/v1/biocare-guest-checkout?callback=paytabs`,payment_methods:["creditcard","mada"],framed:false,customer_details:{name,email:email||"guest@biocaredx.com",phone,street1:"Biocare",city:"Jazan",state:"Jazan",country:"SA",zip:"45142"}};
  if(provider.profile===115900)payload.config_id=3984;
  let payRes:Response,pay:Rec|null=null;try{payRes=await fetch(provider.create,{method:"POST",redirect:"error",headers:{Authorization:provider.key,"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(payload)});pay=rec(await payRes.json().catch(()=>null))}catch{await db.from("care_guest_bookings").update({status:"failed",response_message:"Provider unavailable"}).eq("id",created.id);return reply(req,{code:"PROVIDER_UNAVAILABLE"},502)}
  const paymentUrl=text(pay?.redirect_url),tran=text(pay?.tran_ref);let payment:URL|null=null;try{payment=paymentUrl?new URL(paymentUrl):null;if(!payment||payment.protocol!=="https:"||!PAYTABS_HOSTS.has(payment.hostname)||payment.username||payment.password)throw 0}catch{payment=null}
  if(!payRes.ok||!payment||!tran){await db.from("care_guest_bookings").update({status:"failed",response_message:text(pay?.message)||`HTTP ${payRes.status}`}).eq("id",created.id);return reply(req,{code:"PROVIDER_REJECTED"},502)}
  await db.from("care_guest_bookings").update({status:"pending_payment",tran_ref:tran,payment_url:payment.href,updated_at:new Date().toISOString()}).eq("id",created.id);
  return reply(req,{ok:true,booking_number:bookingNumber,total,currency:"SAR",payment_url:payment.href,session_token:browserToken});
});
