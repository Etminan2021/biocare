import { verifyGuestSelection, verifyQuote, securePaymentUrl } from "../guest-checkout-contract.mjs";

// HTTP boundary for the website. Install only on the first-party host.
// The adapter owns durable limits, quote/booking transactions, provider reconciliation,
// and the reception handoff. No production adapter is enabled by this file.
const path = "/api/guest-checkout";
const cookie = "__Host-biocare_guest";
const tokenPattern = /^[A-Za-z0-9_-]{24,128}$/;
const idPattern = /^[a-z0-9-]{2,50}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const periods = new Set(["08:00-12:00","12:00-16:00","16:00-20:00","20:00-23:00"]);
const ttl = 35 * 60 * 1000;
const methods = {readiness:"GET",quote:"POST",reserve:"POST",checkout:"POST",status:"POST"};
const text = new TextEncoder();
const sameKeys = (v,keys)=>v && typeof v==="object" && !Array.isArray(v) && Object.keys(v).sort().join(",")===keys;
const result = (body,status=200,headers={})=>Response.json(body,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff",...headers}});
const hex = array=>Array.from(new Uint8Array(array),v=>v.toString(16).padStart(2,"0")).join("");
const hexBytes = s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16));

async function bodyOf(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json") throw Error("INVALID_REQUEST");
  const reader=request.body?.getReader(); if(!reader) throw Error("INVALID_REQUEST");
  const parts=[];let bytes=0;
  try {
    for(;;){const {value,done}=await reader.read();if(done)break;bytes+=value.length;
      if(bytes>4096){await reader.cancel();throw Error("INVALID_REQUEST");}parts.push(value);}
  } finally {reader.releaseLock();}
  const data=new Uint8Array(bytes);let i=0;for(const part of parts){data.set(part,i);i+=part.length;}
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data));}catch{throw Error("INVALID_REQUEST");}
}

export function createGuestHttp({origin, key, adapter, clock=Date.now}={}) {
  const configured = typeof origin==="string" && /^https:\/\/[a-z0-9.-]+$/i.test(origin)
    && key instanceof Uint8Array && key.length===32 && adapter
    && ["readiness","rateLimit","quote","reserve","checkout","status"].every(x=>typeof adapter[x]==="function");
  let secret;
  const hmac = () => secret??=crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
  const sign = async data=>hex(await crypto.subtle.sign("HMAC",await hmac(),text.encode(data)));
  const mint = async () => {
    const id=hex(crypto.getRandomValues(new Uint8Array(32))), expiration=clock()+ttl;
    const signed=id+"."+expiration;
    return {id,value:signed+"."+await sign(signed)};
  };
  async function owner(request) {
    const hits=(request.headers.get("cookie")||"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(cookie+"="));
    if(hits.length!==1)return null;
    const parts=/^([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(hits[0].slice(cookie.length+1));
    if(!parts||Number(parts[2])<=clock()||Number(parts[2])>clock()+ttl)return null;
    return await crypto.subtle.verify("HMAC",await hmac(),hexBytes(parts[3]),text.encode(parts[1]+"."+parts[2]))?parts[1]:null;
  }

  return async function guestHttp(request) {
    const url=new URL(request.url);
    const action=url.pathname.startsWith(path+"/")?url.pathname.slice(path.length+1):"";
    if(!Object.hasOwn(methods,action)||url.search)return result({code:"NOT_FOUND"},404);
    if(!configured||url.origin!==origin)return result({code:"UNAVAILABLE"},503);
    if(request.method!==methods[action])return result({code:"METHOD"},405,{allow:methods[action]});
    const source=request.headers.get("sec-fetch-site");
    if((source&&source!=="same-origin"&&source!=="none")||(action!=="readiness"&&request.headers.get("origin")!==origin))
      return result({code:"ORIGIN"},403);
    try {
      const available=await adapter.readiness();
      if(available?.booking!==true||available?.payment!==true||available?.reception!==true
          ||!datePattern.test(available.minDate)||!datePattern.test(available.maxDate)||available.minDate>available.maxDate
          ||!Array.isArray(available.branches)||!available.branches.length||available.branches.length>20
          ||available.branches.some(b=>!idPattern.test(b?.key??"")||typeof b.name!=="string"||b.name.length>120))
        return result({code:"UNAVAILABLE"},503);
      const who=await owner(request);
      // A durable limiter is required before minting sessions or running any action;
      // the adapter must use only a trusted network identity supplied by its runtime.
      if(await adapter.rateLimit({request,session:who,action})!==true)return result({code:"RATE_LIMIT"},429);
      if(action==="readiness"){
        const fresh=who?null:await mint();
        return result({contract:"biocare-guest-v1",quoting:true,checkout:true,
          minDate:available.minDate,maxDate:available.maxDate,branches:available.branches.map(b=>({key:b.key,name:b.name}))},200,
          fresh?{"set-cookie":cookie+"="+fresh.value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+ttl/1000}:{});
      }
      if(!who)return result({code:"GUEST_SESSION_REQUIRED"},401);
      const payload=await bodyOf(request);
      if(action==="quote"){
        if(!sameKeys(payload,"branch,day,itemKeys,period")||!available.branches.some(b=>b.key===payload.branch)
            ||!datePattern.test(payload.day)||payload.day<available.minDate||payload.day>available.maxDate||!periods.has(payload.period))
          throw Error("INVALID_REQUEST");
        const visit=new Date(payload.day+"T12:00:00Z");
        if(!Number.isFinite(+visit)||visit.toISOString().slice(0,10)!==payload.day||
            (visit.getUTCDay()===5&&["08:00-12:00","12:00-16:00"].includes(payload.period)))throw Error("INVALID_REQUEST");
        const keys=verifyGuestSelection(payload.itemKeys).map(x=>x.key);
        const quote=await adapter.quote(who,{itemKeys:keys,branch:payload.branch,day:payload.day,period:payload.period});
        return result({...verifyQuote(keys,quote,clock()),itemKeys:keys});
      }
      if(action==="reserve"){
        if(!sameKeys(payload,"contactProof,quoteId,requestId")||
           [payload.contactProof,payload.quoteId,payload.requestId].some(x=>typeof x!=="string"||!tokenPattern.test(x)))throw Error("INVALID_REQUEST");
        // contactProof is an opaque proof from a first-party owner-verified flow;
        // reserve must consume it idempotently and verify the active quote and branch.
        const x=await adapter.reserve(who,payload);
        if(!x||!tokenPattern.test(x.reference)||x.state!=="pending_payment")return result({code:"UNAVAILABLE"},503);
        return result({reference:x.reference,state:x.state});
      }
      if(!sameKeys(payload,"reference")||typeof payload.reference!=="string"||!tokenPattern.test(payload.reference))throw Error("INVALID_REQUEST");
      const x=await adapter[action](who,payload.reference);
      if(x===null)return result({code:"NOT_FOUND"},404);
      if(action==="checkout"){
        if(x?.state!=="checkout_open")return result({code:"PAYMENT_NOT_CONFIRMED"},409);
        return result({state:"checkout_open",paymentUrl:securePaymentUrl(x.paymentUrl)});
      }
      if(!["pending_payment","checkout_open","paid","rejected","unconfirmed"].includes(x?.state))return result({code:"UNAVAILABLE"},503);
      return result({state:x.state});
    } catch(error) {
      const code=error?.message;
      if(["INVALID_REQUEST","INVALID_SELECTION"].includes(code))return result({code},400);
      if(code==="NOT_FOUND")return result({code},404);
      if(code==="CONFLICT")return result({code},409);
      return result({code:"UNAVAILABLE"},503);
    }
  };
}
