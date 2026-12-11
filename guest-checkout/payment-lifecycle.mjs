// D1 payment lifecycle; no payment creation without an existing owner-bound reservation.
import {securePaymentUrl} from "../guest-checkout-contract.mjs";
export function guestPaymentLifecycle(db, provider, clock=Date.now){
 const row=(session,ref)=>db.prepare("SELECT * FROM web_guest_payment WHERE session_id=? AND reference=?").bind(session,ref).first();
 const update=(sql,...values)=>db.prepare(sql).bind(...values).run();
 const args=r=>({cartId:r.cart_id,totalHalalas:r.total_halalas});
 async function reconcile(r){
   if(!r||!r.provider_ref)return r?.state==="creating"?{state:"unconfirmed"}:r?{state:r.state}:null;
   if(r.state==="paid")return {state:"paid"};
   let response;
   try{response=await provider.query(args(r),r.provider_ref);}catch{return {state:"unconfirmed"};}
   if(!["paid","rejected"].includes(response?.state))return {state:"unconfirmed"};
   await update("UPDATE web_guest_payment SET state=?,updated_at=? WHERE reference=? AND provider_ref=? AND state IN ('checkout_open','unconfirmed','rejected')",response.state,clock(),r.reference,r.provider_ref);
   const actual=await row(r.session_id,r.reference);
   return {state:actual.state};
 }
 return {
   async checkout(session,ref){
     const r=await row(session,ref);
     if(!r)return null;
     if(r.state==="checkout_open"&&r.expires_at>clock())return {state:r.state,paymentUrl:securePaymentUrl(r.payment_url)};
     if(r.state!=="pending_payment"||r.expires_at<=clock())return {state:"unconfirmed"};
     const locked=await update("UPDATE web_guest_payment SET state='creating',updated_at=? WHERE reference=? AND session_id=? AND state='pending_payment' AND expires_at>?",clock(),ref,session,clock());
     if(locked.meta?.changes!==1)return {state:"unconfirmed"};
     try{
       const response=await provider.create(args(r));
       const url=securePaymentUrl(response.paymentUrl);
       const saved=await update("UPDATE web_guest_payment SET state='checkout_open',provider_ref=?,payment_url=?,updated_at=? WHERE reference=? AND session_id=? AND state='creating'",response.reference,url,clock(),ref,session);
       if(saved.meta?.changes!==1)return {state:"unconfirmed"};
       return {state:"checkout_open",paymentUrl:url};
     }catch{
       // No retry after an ambiguous provider create. Reconcile administratively.
       await update("UPDATE web_guest_payment SET state='unconfirmed',updated_at=? WHERE reference=? AND session_id=? AND state='creating'",clock(),ref,session);
       return {state:"unconfirmed"};
     }
   },
   async status(session,ref){return reconcile(await row(session,ref));},
   async callback(providerRef){
     if(typeof providerRef!=="string"||! /^[A-Za-z0-9_-]{8,100}$/.test(providerRef))return null;
     // Untrusted callback is only a hint. Provider query is authoritative.
     const r=await db.prepare("SELECT * FROM web_guest_payment WHERE provider_ref=?").bind(providerRef).first();
     return reconcile(r);
   }
 };
}
