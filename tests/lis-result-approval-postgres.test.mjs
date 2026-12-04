// Run on an isolated local machine: npm install --no-save @electric-sql/pglite@0.3.14
// then node --test tests/lis-result-approval-postgres.test.mjs.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

const migration = process.env.BIOCARE_RESULT_SQL ?? await readFile(new URL('../supabase/migrations/20261204093000_lis_result_approval_events.sql',import.meta.url),'utf8');
const p1='12345678-1234-4000-8000-000000000001',p2='12345678-1234-4000-8000-000000000002';
const o1='00000000-0000-4000-8000-000000000001',o2='00000000-0000-4000-8000-000000000002';
const o3='00000000-0000-4000-8000-000000000003';

async function tempDb(){
  const db=new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create type care_status as enum ('review','completed','cancelled');
    create table care_orders(id uuid primary key, patient_id uuid not null, order_number text not null unique, status care_status not null default 'review', updated_at timestamptz not null default now(), paid boolean not null default false);
    create table care_order_events(order_id uuid references care_orders, status care_status, actor_id uuid);
    create table care_notifications(patient_id uuid, title text, body text);
    create table care_result_reports(order_id uuid references care_orders, report_url text);
    grant select, update on care_orders to service_role;
    grant select, insert on care_order_events, care_notifications to service_role;
    insert into care_orders(id, patient_id, order_number, status)
      values ('${o1}','${p1}','BC-QA-1','review'), ('${o2}','${p2}','BC-QA-2','review'), ('${o3}','${p1}','BC-QA-3','cancelled');
    `);
  await db.exec(migration);
  return db;
}
async function apply(db,args){
  const r=await db.query('select public.care_apply_lis_result_approval_v1($1,$2,$3,$4::uuid) as result',args);
  return r.rows[0].result;
}
async function count(db,table){
  const r=await db.query('select count(*)::int as count from '+table);
  return r.rows[0].count;
}

test('actual PostgreSQL: service role can atomically approve once, with no link or payment writes',async()=>{
 const db=await tempDb();
 try{
   await db.exec('set role service_role');
   assert.deepEqual(await apply(db,['BC-QA-1','RPT-1','lis-outbox:OUT-QA1',p1]),{outcome:'applied',bookingId:'BC-QA-1',status:'completed'});
   assert.equal((await apply(db,[o1,'RPT-1','lis-outbox:OUT-QA1',p1])).outcome,'duplicate');
   assert.equal((await apply(db,['BC-QA-1','RPT-1','lis-outbox:OUT-QA2',p1])).outcome,'duplicate');
   assert.equal((await apply(db,['BC-QA-1','RPT-1',null,null])).outcome,'duplicate');
   assert.equal((await apply(db,['BC-QA-2','RPT-2','lis-outbox:OUT-QA2',p2])).outcome,'event_id_conflict');
   assert.equal((await apply(db,['BC-QA-2','RPT-2','lis-outbox:OUT-QA3',p1])).outcome,'patient_mismatch');
   assert.equal((await apply(db,['BC-QA-3','RPT-3','lis-outbox:OUT-QA3',p1])).outcome,'booking_cancelled');
   assert.equal((await apply(db,['missing','RPT-4',null,null])).outcome,'booking_not_found');
   assert.equal((await apply(db,['BC-QA-1','RPT-1','invalid',null])).outcome,'invalid_approval');
   assert.equal(await count(db,'care_lis_result_approvals'),1);
   assert.equal(await count(db,'care_lis_result_event_ids'),2);
   assert.equal(await count(db,'care_notifications'),1);
   assert.equal(await count(db,'care_order_events'),1);
   await db.exec('reset role');
   assert.equal(await count(db,'care_result_reports'),0);
   assert.deepEqual((await db.query('select patient_id::text,paid from care_orders where id=$1',[o1])).rows,[{patient_id:p1,paid:false}]);
   assert.deepEqual((await db.query('select patient_id::text from care_notifications')).rows,[{patient_id:p1}]);
 }finally{await db.close();}
});

test('actual PostgreSQL: notification failure rolls back claims, order, and history; retry works',async()=>{
 const db=await tempDb();
 try{
   await db.exec("alter table care_notifications add constraint no_notice check (title <> 'تحديث نتيجة الطلب'); set role service_role");
   await assert.rejects(()=>apply(db,['BC-QA-1','RPT-1','lis-outbox:OUT-QA1',p1]));
   for(const table of ['care_lis_result_event_ids','care_lis_result_approvals','care_order_events','care_notifications']) assert.equal(await count(db,table),0,table);
   assert.equal((await db.query('select status::text from care_orders where id=$1',[o1])).rows[0].status,'review');
   await db.exec('reset role; alter table care_notifications drop constraint no_notice; set role service_role');
   assert.equal((await apply(db,['BC-QA-1','RPT-1','lis-outbox:OUT-QA1',p1])).outcome,'applied');
   assert.equal(await count(db,'care_notifications'),1);
 }finally{await db.close();}
});

test('actual PostgreSQL: anonymous and authenticated identities have no function or ledger access',async()=>{
 const db=await tempDb();
 try{
   for(const role of ['anon','authenticated']){
     await db.exec('set role '+role);
     await assert.rejects(()=>apply(db,['BC-QA-1','RPT-1',null,p1]), /permission denied/);
     await assert.rejects(()=>count(db,'care_lis_result_approvals'), /permission denied/);
     await assert.rejects(()=>count(db,'care_lis_result_event_ids'), /permission denied/);
     await db.exec('reset role');
   }
   assert.equal(await count(db,'care_notifications'),0);
 }finally{await db.close();}
});

test('actual PostgreSQL: overlapping callers see one logical notification',async()=>{
 const db=await tempDb();
 try{
   await db.exec('set role service_role');
   const outcomes=await Promise.all(Array.from({length:8},(_,i)=>
     apply(db,['BC-QA-1','RPT-1','lis-outbox:OUT-sim'+i,p1])));
   assert.equal(outcomes.filter(x=>x.outcome==='applied').length,1);
   assert.equal(outcomes.filter(x=>x.outcome==='duplicate').length,7);
   assert.equal(await count(db,'care_notifications'),1);
   assert.equal(await count(db,'care_order_events'),1);
 }finally{await db.close();}
});
