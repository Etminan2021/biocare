import assert from "node:assert/strict";
import { createGuestHttp } from "./guest-http.mjs";
const origin="https://checkout.example.test";
const uri=origin+"/api/guest-checkout/";
let now=Date.parse("2026-12-05T12:00:00Z"),ready=true,limit=true,calls=[],reservationOwner="",unsafe=false;
const price={id:"q".repeat(32),currency:"SAR",totalHalalas:16900,itemKeys:["package:P009"],expiresAt:now+300000};
const ref="r".repeat(40);
const adapter={
 readiness:async()=>({booking:true,payment:true,reception:ready,branches:[{key:"jazan-airport",name:"Synthetic"}],minDate:"2026-12-05",maxDate:"2026-12-31"}),
 rateLimit:async()=>limit,
 quote:async(owner,p)=>{calls.push(["quote",owner,p]);return price},
 reserve:async(owner,p)=>{calls.push(["reserve",owner,p]);if(p.quoteId!==price.id)throw Error("NOT_FOUND");reservationOwner=owner;return{reference:ref,state:"pending_payment"}},
 checkout:async(owner)=>owner!==reservationOwner?null:{state:"checkout_open",paymentUrl:unsafe?"https://notpaytabs.example/payment/page/Test":"https://secure.paytabs.sa/payment/page/Test"},
 status:async(owner)=>owner!==reservationOwner?null:{state:"paid",secret:"must never leave gateway"}
};
const handler=createGuestHttp({origin,key:crypto.getRandomValues(new Uint8Array(32)),adapter,clock:()=>now});
const request=(path,{cookie,originHeader=origin,payload,body,site}={})=>new Request(uri+path,{method:payload||body?"POST":"GET",headers:{...(cookie?{cookie}:{}),...(payload||body?{origin:originHeader,"content-type":"application/json"}:{}),...(site?{"sec-fetch-site":site}:{})},body:body??(payload?JSON.stringify(payload):undefined)});
const test=async(p,o,status)=>{const r=await handler(request(p,o));assert.equal(r.status,status,p+" "+JSON.stringify(o));return r};
const visit={branch:"jazan-airport",day:"2026-12-11",period:"16:00-20:00",itemKeys:["package:P009"]};
assert.equal((await createGuestHttp()(request("readiness"))).status,503);
ready=false; await test("readiness",{},503); ready=true;
limit=false; await test("readiness",{},429); limit=true;
await test("checkout",{},405);
await test("readiness",{site:"cross-site"},403);
const minted=await test("readiness",{},200);
const set=minted.headers.get("set-cookie");assert.match(set,/^__Host-biocare_guest=.*; Path=\/; Secure; HttpOnly; SameSite=Strict;/);
const cookie=set.split(";")[0];
assert.equal((await test("readiness",{cookie},200)).headers.has("set-cookie"),false);
await test("quote",{payload:visit},401);
await test("quote",{cookie:cookie+"f",payload:visit},401);
await test("quote",{cookie:cookie+"; "+cookie,payload:visit},401);
await test("quote",{cookie,payload:visit,originHeader:"https://unrelated.example"},403);
await test("quote",{cookie,payload:{...visit,totalHalalas:1}},400);
await test("quote",{cookie,payload:{...visit,period:"08:00-12:00"}},400);
await test("quote",{cookie,payload:{...visit,day:"2026-12-32"}},400);
await test("quote",{cookie,body:" ".repeat(4097)},400);
assert.equal(calls.length,0);
const quoted=await (await test("quote",{cookie,payload:visit},200)).json();
assert.equal(quoted.totalHalalas,16900);
await test("reserve",{cookie,payload:{quoteId:quoted.id,requestId:"d".repeat(24)}},400);
const reserv=await (await test("reserve",{cookie,payload:{quoteId:quoted.id,requestId:"d".repeat(24),contactProof:"p".repeat(32)}},200)).json();
const another=(await test("readiness",{},200)).headers.get("set-cookie").split(";")[0];
for(const action of ["status","checkout"])await test(action,{cookie:another,payload:{reference:reserv.reference}},404);
assert.equal((await (await test("checkout",{cookie,payload:{reference:reserv.reference}},200)).json()).paymentUrl,"https://secure.paytabs.sa/payment/page/Test");
unsafe=true;await test("checkout",{cookie,payload:{reference:reserv.reference}},503);
assert.deepEqual(await (await test("status",{cookie,payload:{reference:reserv.reference}},200)).json(),{state:"paid"});
now+=36*60*1000;await test("status",{cookie,payload:{reference:reserv.reference}},401);
console.log("PASS: 25 assertions across rollout gate, signed session, request origin, limits, trusted prices, provider URL, and ownership");
