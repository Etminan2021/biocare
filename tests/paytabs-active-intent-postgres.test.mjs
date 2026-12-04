import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const migration = await readFile(new URL('../supabase/migrations/20261204115100_one_active_paytabs_intent.sql',import.meta.url),'utf8');
test('PostgreSQL prevents concurrent active PayTabs checkout for the same booking',async()=>{
  const db=new PGlite();
  try {
    await db.exec('create table public.care_payments (id text primary key, order_id text not null, provider text not null, status text not null)');
    await db.exec(migration);
    const insert=(id,order,provider,status)=>db.query('insert into care_payments values ($1,$2,$3,$4)',[id,order,provider,status]);
    const overlaps=await Promise.allSettled([insert('a','one','paytabs','initiated'),insert('b','one','paytabs','pending')]);
    assert.equal(overlaps.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(overlaps.find(r=>r.status==='rejected').reason.code,'23505');
    await db.exec("update care_payments set status='failed'");
    await insert('c','one','paytabs','pending');
    await insert('d','two','paytabs','paid');
    await assert.rejects(()=>insert('e','two','paytabs','initiated'), e=>e.code==='23505');
    await insert('f','two','other_provider','pending');
    assert.equal((await db.query('select count(*)::int n from care_payments')).rows[0].n,4);
  } finally {await db.close();}
});
