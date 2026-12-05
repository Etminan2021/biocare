// Isolated QA only. Deploy with verify_jwt=false and provision a dedicated SHA-256 token digest.
// Apply reception-queue.sql first. This endpoint never creates or changes bookings.
const qa="https://qbxmiysakxdveseohinj.supabase.co";
const path="/functions/v1/biocare-guest-reception-qa";
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
Deno.serve(async (request:Request)=>{
  const expected=Deno.env.get("GUEST_RECEPTION_QA_TOKEN_SHA256")??"";
  if(Deno.env.get("SUPABASE_URL")!==qa||!(/^[a-f0-9]{64}$/.test(expected))) return reply({error:"not_found"},404);
  const u=new URL(request.url);
  if(request.method!=="GET"||!([path,"/biocare-guest-reception-qa"].includes(u.pathname))||u.search) return reply({error:"not_found"},404);
  const token=request.headers.get("x-biocare-qa-reception-token")??"";
  if(!/^[a-f0-9]{64}$/.test(token))return reply({error:"unauthorized"},401);
  const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
  let mismatch=0;
  for(let i=0;i<32;i++)mismatch|=hash[i]^Number.parseInt(expected.slice(i*2,i*2+2),16);
  if(mismatch!==0)return reply({error:"unauthorized"},401);
  const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!key)return reply({error:"queue_unavailable"},503);
  const query=new URL(qa+"/rest/v1/biocare_guest_qa_reception_queue");
  query.search=new URLSearchParams({select:"reservation_id,requested_date,requested_period,item_keys,total_halalas",
    branch:"eq.jazan-airport-qa",order:"created_at.desc,reservation_id.asc",limit:"25"}).toString();
  try{
    const r=await fetch(query,{redirect:"manual",signal:AbortSignal.timeout(4000),headers:{apikey:key,authorization:"Bearer "+key}});
    if(r.status!==200||r.redirected)return reply({error:"queue_unavailable"},502);
    const rows=await r.json();
    if(!Array.isArray(rows)||rows.length>25)return reply({error:"queue_unavailable"},502);
    return reply({items:rows});
  }catch{return reply({error:"queue_unavailable"},502);}
});
