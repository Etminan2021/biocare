import {createClient} from "npm:@supabase/supabase-js@2";
import {gate,expiresAt} from "./qa-gate.ts";
const qa="https://qbxmiysakxdveseohinj.supabase.co";
const worker="https://biocare-lis-qa-acceptance.wild-butterfly-9d21.workers.dev";
const provider="https://secure.paytabs.sa";
const catalogAllow={"package:P009":{"type":"package","ref":"P009"},"package:P011":{"type":"package","ref":"P011"},"package:P015":{"type":"package","ref":"P015"},"package:P001":{"type":"package","ref":"P001"},"package:P002":{"type":"package","ref":"P002"},"test:CBC":{"type":"test","ref":"CBC"},"test:Vitamin D":{"type":"test","ref":"Vitamin D"},"test:Vitamin B12":{"type":"test","ref":"Vitamin B12"},"test:Ferritin":{"type":"test","ref":"Ferritin"},"test:HbA1C":{"type":"test","ref":"HbA1C"},"test:FBS":{"type":"test","ref":"FBS"},"test:TSH":{"type":"test","ref":"TSH"},"test:Cholesterol Total":{"type":"test","ref":"Cholesterol Total"},"test:Cholesterol LDL":{"type":"test","ref":"Cholesterol LDL"},"test:Triglycerides":{"type":"test","ref":"Triglycerides"}};
const table="biocare_guest_qa_reservations";
const uid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const send=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
async function hash(s:string){
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))), b=>b.toString(16).padStart(2,"0")).join("");
}
function money(v:unknown) {
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(String(v))) return 0;
  return Math.round(Number(v)*100);
}
async function loadCatalog() {
  const address=new URL(Deno.env.get("PAYTABS_TEST_CATALOG_URL")!);
  if (address.origin!=="https://raw.githubusercontent.com" ||
      !/^\/Etminan2021\/biocare\/[0-9a-f]{40}\/catalog\.js$/i.test(address.pathname)) throw new Error("catalog");
  const response=await fetch(address,{redirect:"error",signal:AbortSignal.timeout(5000)});
  if(!response.ok) throw new Error("catalog");
  const match=(await response.text()).match(/const b64\s*=\s*"([A-Za-z0-9+/=]+)"/);
  if(!match || match[1].length > 3000000) throw new Error("catalog");
  const bytes=Uint8Array.from(atob(match[1]),c=>c.charCodeAt(0));
  return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}
function safeProviderUrl(raw: string) {
  const u = new URL(raw);
  if (u.origin!==provider || u.username || u.password || u.search || u.hash ||
      !/^\/payment\/page\/[a-z0-9]+\/?$/i.test(u.pathname)) throw new Error("payment_url");
  return u.href;
}
Deno.serve(async (req:Request) => {
  if(Deno.env.get("SUPABASE_URL")!==qa || Deno.env.get("PAYTABS_MODE")!=="test" ||
      Deno.env.get("PAYTABS_TEST_PROFILE_ID")!=="112715" ||
      Deno.env.get("PAYTABS_TEST_BASE_URL")!==provider) return send({code:"QA_DISABLED"},503);
  if(req.method!=="POST") return send({code:"METHOD"},405);
  if(Date.now()>expiresAt || req.headers.get("authorization")!=="Bearer "+gate) return send({code:"AUTH_REQUIRED"},401);
  try {
    const raw = await req.text();
    if(raw.length>4096) return send({code:"SIZE"},413);
    const b=JSON.parse(raw); const owner=req.headers.get("x-guest-session")??"";
    if(!/^[a-f0-9]{64}$/.test(owner)) return send({code:"GUEST_SESSION_REQUIRED"},401);
    if(!b||!uid.test(b.requestId??"")) return send({code:"INVALID_REQUEST"},400);
    const ownerHash=await hash(owner);
    const db=createClient(qa,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
    const apiKey=Deno.env.get("PAYTABS_TEST_SERVER_KEY")?.trim();
    if(!apiKey) return send({code:"QA_DISABLED"},503);
    const pay = (route:string,payload:unknown)=>fetch(provider+route,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"content-type":"application/json","authorization":apiKey},body:JSON.stringify(payload)
    });
    const row=async()=>await db.from(table).select("id,request_id,owner_hash,item_keys,total_halalas,state,tran_ref,branch,appointment_date,requested_period")
      .eq("request_id",b.requestId).eq("owner_hash",ownerHash).maybeSingle();
    if(b.action==="reserve"){
      if(Object.keys(b).sort().join(",")!=="action,branch,day,itemKeys,period,requestId" || b.branch!=="jazan-airport" ||
        typeof b.day!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.day) || typeof b.period!=="string") return send({code:"INVALID_REQUEST"},400);
      if(!Array.isArray(b.itemKeys)||b.itemKeys.length<1||b.itemKeys.length>15||
         new Set(b.itemKeys).size!==b.itemKeys.length||b.itemKeys.some((k:unknown)=>typeof k!=="string"||!Object.hasOwn(catalogAllow,k)))
        return send({code:"INVALID_SELECTION"},400);
      const keys=b.itemKeys.slice().sort();
      const existing=await row(); if(existing.error) throw new Error("db");
      if(existing.data){
        if(JSON.stringify(existing.data.item_keys)!==JSON.stringify(keys)||existing.data.appointment_date!==b.day||existing.data.requested_period!==b.period) return send({code:"REQUEST_CONFLICT"},409);
        return send({state:existing.data.state,totalHalalas:existing.data.total_halalas,currency:"SAR"});
      }
      const visit=await db.rpc("biocare_guest_qa_visit",{p_branch:b.branch,p_date:b.day,p_period:b.period});
      if(visit.error||visit.data?.ok!==true)return send({code:visit.data?.code??"INVALID_VISIT"},400);
      const catalog=await loadCatalog();
      const prices=keys.map((k:keyof typeof catalogAllow)=>{
        const x=catalogAllow[k];
        const record=x.type==="test"?catalog.tests.find((i:any)=>i.code===x.ref&&i.official===true):catalog.packages.find((i:any)=>i.id===x.ref);
        return record&&record.active!==false?money(record.price):0;
      });
      const total=prices.reduce((n:number,v:number)=>n+v,0);
      if(prices.some((x:number)=>x<=0)||total>2000000) return send({code:"UNAVAILABLE"},409);
      const day=visit.data.requestedDate;
      const made=await db.from(table).insert({request_id:b.requestId,owner_hash:ownerHash,item_keys:keys,total_halalas:total,
        branch:"jazan-airport-qa",appointment_date:day,requested_period:visit.data.preferredPeriod}).select("state,appointment_date").single();
      if(made.error){if(made.error.code==="23505")return send({code:"REQUEST_CONFLICT"},409);throw new Error("db");}
      return send({state:made.data.state,visitState:"requested",appointmentDate:made.data.appointment_date,preferredPeriod:visit.data.preferredPeriod,totalHalalas:total,currency:"SAR"},201);
    }
    if(!["checkout","status"].includes(b.action)||Object.keys(b).sort().join(",")!=="action,requestId")
      return send({code:"INVALID_REQUEST"},400);
    const r=await row();if(r.error) throw new Error("db");
    if(!r.data)return send({code:"NOT_FOUND"},404);
    const x=r.data;const cart="GBQ-"+x.id.replaceAll("-","").slice(0,24).toUpperCase();
    if(b.action==="status"){
      if(!x.tran_ref||["paid","rejected"].includes(x.state)) return send({state:x.state,totalHalalas:x.total_halalas,currency:"SAR"});
      try{
        const reply=await pay("/payment/query",{profile_id:112715,tran_ref:x.tran_ref});
        const v=await reply.json();
        if(reply.ok&&v.tran_ref===x.tran_ref&&v.cart_id===cart&&v.cart_currency==="SAR"&&money(v.cart_amount)===x.total_halalas&&
           String(v.tran_type).toLowerCase()==="sale"&&(!v.profile_id||String(v.profile_id)==="112715")){
          const resp=v.payment_result?.response_status;
          const state=resp==="A"?"paid":(["D","E","V","X"].includes(resp)?"rejected":null);
          if(state){
            const w=await db.from(table).update({state}).eq("id",x.id).eq("state","checkout_open").select("state").maybeSingle();
            if(!w.error&&w.data) return send({state:w.data.state,totalHalalas:x.total_halalas,currency:"SAR"});
          }
        }
      }catch{/* An unknown provider state never allows a new payment. */}
      return send({state:"unconfirmed",totalHalalas:x.total_halalas,currency:"SAR"});
    }
    const lock=await db.from(table).update({state:"initiating"}).eq("id",x.id).eq("state","pending_payment").select("id").maybeSingle();
    if(lock.error)throw new Error("db");
    if(!lock.data)return send({code:"PAYMENT_IN_PROGRESS"},409);
    try{
      const response=await pay("/payment/request",{profile_id:112715,tran_type:"sale",tran_class:"ecom",cart_id:cart,
        cart_currency:"SAR",cart_amount:(x.total_halalas/100).toFixed(2),cart_description:"Biocare guest QA only",
        payment_methods:["creditcard"],paypage_lang:"ar",framed:true,framed_return_top:true,return:worker+"/original-app/app.html"});
      const v=await response.json();
      if(!response.ok||v.cart_id!==cart||!/^TST[A-Z0-9]+$/.test(v.tran_ref??"")||
         (v.profileId!=null&&String(v.profileId)!=="112715"))throw new Error("provider");
      const url=safeProviderUrl(v.redirect_url);
      const saved=await db.from(table).update({state:"checkout_open",tran_ref:v.tran_ref}).eq("id",x.id).eq("state","initiating").select("id").single();
      if(saved.error||!saved.data)throw new Error("db");
      return send({state:"checkout_open",paymentUrl:url,totalHalalas:x.total_halalas,currency:"SAR"});
    }catch{
      await db.from(table).update({state:"unconfirmed"}).eq("id",x.id).eq("state","initiating");
      return send({code:"PROVIDER_UNCONFIRMED"},502);
    }
  } catch {
    return send({code:"QA_UNAVAILABLE"},502);
  }
});
