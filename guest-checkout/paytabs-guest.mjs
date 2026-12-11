// Guest checkout PayTabs adapter: explicit profile and approval gate; server only.
// The durable booking service must reserve the checkout attempt before calling create.
import { securePaymentUrl } from "../guest-checkout-contract.mjs";
const root="https://secure.paytabs.sa";
const refPattern=/^[A-Z0-9_-]{8,100}$/i;
const cartPattern=/^BCG-[A-Z0-9]{16,32}$/;
const money=v=>/^\d{1,7}(?:\.\d{1,2})?$/.test(String(v))?Math.round(Number(v)*100):null;
function validate(order){
 if(!cartPattern.test(order?.cartId??"")||!Number.isSafeInteger(order.totalHalalas)||order.totalHalalas<1||order.totalHalalas>2000000)throw Error("INVALID_ORDER");
}
export function makePayTabsGuest({mode,profileId,serverKey,origin,liveApproved=false,fetcher=fetch}={}){
 const validOrigin=mode==="test"?/^https:\/\/[a-z0-9.-]+$/i.test(origin??""):origin==="https://biocaredx.com";
 if(!validOrigin||typeof serverKey!=="string"||!serverKey.trim()||!/^\d{1,12}$/.test(String(profileId))||
    !["test","live"].includes(mode)|| (mode==="test"&&String(profileId)!=="112715")||
    (mode==="live"&&(!liveApproved||String(profileId)!=="115900")))throw Error("PAYMENT_NOT_CONFIGURED");
 async function call(path,body){
  const response=await fetcher(root+path,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(10000),headers:{"Content-Type":"application/json",Authorization:serverKey},body:JSON.stringify({profile_id:Number(profileId),...body})});
  if(!response.ok||response.redirected)throw Error("PROVIDER_UNCONFIRMED");
  return response.json();
 }
 function matches(v,order,ref){
  return v?.tran_ref===ref && v.cart_id===order.cartId && v.cart_currency==="SAR" &&
   money(v.cart_amount)===order.totalHalalas && String(v.tran_type).toLowerCase()==="sale" &&
   (v.profile_id==null||String(v.profile_id)===String(profileId)) &&
   (mode==="test"?/^TST[A-Z0-9]+$/i.test(ref):!/^TST/i.test(ref));
 }
 return Object.freeze({
  async create(order){
   validate(order);
   // PayTabs owns card entry. No PAN/CVV or clinical details are sent by this adapter.
   const v=await call("/payment/request",{cart_id:order.cartId,cart_currency:"SAR",cart_amount:(order.totalHalalas/100).toFixed(2),
    cart_description:"Biocare online booking",tran_type:"sale",tran_class:"ecom",payment_methods:["creditcard"],paypage_lang:"ar",
    callback:origin+"/api/guest-checkout/paytabs-callback",return:origin+"/guest-booking.html",framed:false});
   if(!refPattern.test(v?.tran_ref??"")||v.cart_id!==order.cartId||(v.profileId!=null&&String(v.profileId)!==String(profileId))||
      (mode==="test"?!/^TST/i.test(v.tran_ref):/^TST/i.test(v.tran_ref)))throw Error("PROVIDER_UNCONFIRMED");
   return {reference:v.tran_ref,paymentUrl:securePaymentUrl(v.redirect_url)};
  },
  async query(order,reference){
   validate(order);
   if(!refPattern.test(reference??""))throw Error("INVALID_REFERENCE");
   const v=await call("/payment/query",{tran_ref:reference});
   if(!matches(v,order,reference))return {state:"unconfirmed"};
   return {state:v.payment_result?.response_status==="A"?"paid":(["D","E","V","X"].includes(v.payment_result?.response_status)?"rejected":"unconfirmed")};
  }
 });
}
