import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const [approval, access]=await Promise.all(['20261204093000_lis_result_approval_events.sql','20261204120000_private_patient_report_access.sql']
  .map(file=>readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8')));
const p1='12345678-1234-4000-8000-000000000001',p2='12345678-1234-4000-8000-000000000002';
const o1='00000000-0000-4000-8000-000000000001';

test('PostgreSQL binds verified ingress identity and denies cross-account, revoked or legacy-unbound reports',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon;create role authenticated;create role service_role bypassrls;
      create table care_orders(id uuid primary key, patient_id uuid, order_number text unique, status text, updated_at timestamptz);
      create table care_order_events(order_id uuid, status text, actor_id uuid);
      create table care_notifications(patient_id uuid, title text, body text);
      grant select,update on care_orders to service_role;
      grant insert on care_order_events,care_notifications to service_role;
      insert into care_orders values('${o1}','${p1}','BOOK-1','review',now());
    `+approval+access);
    await db.exec('set role service_role');
    const apply=async (booking,report,patient)=>(await db.query('select public.care_apply_lis_result_approval_v1($1,$2,null,$3) as result',[booking,report,patient])).rows[0].result.outcome;
    const get=async (booking,patient)=>(await db.query('select * from public.care_private_report_access_v1($1,$2)',[booking,patient])).rows;
    assert.equal(await apply(o1,'REPORT1',p1),'applied');
    assert.equal(await apply('BOOK-1','REPORT1',p1),'duplicate');
    assert.deepEqual(await get('BOOK-1',p1),[{source_booking_id:o1,source_patient_id:p1,report_id:'REPORT1'}]);
    assert.deepEqual(await get('BOOK-1',p2),[]);
    assert.deepEqual(await get('BOOK-1',null),[]);
    assert.equal(await apply('BOOK-1','NOT-MINE',p2),'patient_mismatch');
    assert.equal(await apply('BOOK-1','LEGACY',null),'applied');
    assert.deepEqual(await get('BOOK-1',p1),[],'no stale report when latest result is unbound');
    assert.equal(await apply('BOOK-1','LATEST',p1),'applied');
    assert.equal((await get('BOOK-1',p1))[0].report_id,'LATEST');
    await db.exec("update care_private_report_bindings set revoked_at=now() where report_id='LATEST'");
    assert.deepEqual(await get('BOOK-1',p1),[],'no stale report when latest result is revoked');
    await db.exec('reset role;set role authenticated');
    await assert.rejects(()=>get('BOOK-1',p1),/permission denied/);
    await assert.rejects(()=>db.query('select * from care_private_report_bindings'),/permission denied/);
    await db.exec('reset role;set role anon');
    await assert.rejects(()=>get('BOOK-1',p1),/permission denied/);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as n from care_notifications')).rows[0].n,3);
  }finally{await db.close()}
});
