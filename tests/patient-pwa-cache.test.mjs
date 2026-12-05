import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const TEST_SCOPE = 'https://example.invalid/biocare/';

function boot() {
  const events = new Map(), stores = new Map(), calls = [], visits = [];
  let skipped = 0, claimed = 0;
  function cache(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const records = stores.get(name);
    return { async put(key, response) { records.set(String(key), response.clone()); },
      async match(key) { return records.get(String(key))?.clone(); } };
  }
  const response = (body, type, opts={}) =>
    new Response(body, { status: opts.status || 200, headers:{'content-type':type,...opts.headers} });
  let route = request => response(request.url,
    request.url.includes('.html') ? 'text/html' :
    request.url.includes('.css') ? 'text/css' :
    request.url.includes('.png') ? 'image/png' :
    request.url.includes('.webmanifest') ? 'application/manifest+json' : 'application/javascript');
  vm.runInNewContext(worker, {
    self: { registration:{ scope:TEST_SCOPE }, addEventListener:(name, cb)=>events.set(name,cb),
      skipWaiting:async()=>{skipped++;}, clients:{claim:async()=>{claimed++;},openWindow:async url=>visits.push(url)} },
    caches: { open:async name=>cache(name), keys:async()=>[...stores.keys()], delete:async name=>stores.delete(name) },
    fetch:async request=>{calls.push(request);return route(request);}, Request, Response, URL
  });
  function life(name) {
    let result;
    events.get(name)({waitUntil:p=>{result=p;}});
    return result;
  }
  function request(path, options) {
    let result;
    events.get('fetch')({ request:new Request(new URL(path,TEST_SCOPE),options), respondWith:p=>{result=p;} });
    return result;
  }
  return { stores, cache, calls, visits, life, request, response,
    skipped:()=>skipped, claimed:()=>claimed, changeRoute:fn=>{route=fn;}, events };
}

test('install caches only declared public app files, including exact versioned URLs', async () => {
  const t=boot();
  await t.life('install');
  assert.equal(t.skipped(),1);
  assert.ok(t.calls.some(req=>req.url===TEST_SCOPE+'saleem.js?v=3'));
  assert.ok(t.calls.some(req=>req.url===TEST_SCOPE+'biocare-intro.css?v=1'));
  for (const path of ['styles.css','styles.css?v=10','styles.css?v=11']) assert.ok(t.calls.some(req=>req.url===TEST_SCOPE+path));
  assert.ok(t.calls.every(req=>req.credentials==='omit' && req.cache==='reload' && req.redirect==='error'));
  assert.ok(!t.calls.some(req=>/api|report|token|checkout|[?&]code=/.test(new URL(req.url).search+new URL(req.url).pathname)));
});

test('missing, private and wrong-MIME install resources fail without activating', async () => {
  for(const [type,options] of [['text/html',{}],['text/javascript',{status:404}],['text/javascript',{headers:{'cache-control':'private'}}]]) {
    const t=boot();
    t.changeRoute(req=>t.response('bad',type,options));
    await assert.rejects(t.life('install'));
    assert.equal(t.skipped(),0);
  }
});

test('activation clears only old Biocare PWA caches; unrelated site caches remain', async () => {
  const t=boot();
  t.cache('biocare-patient-experience-v14-20261201');
  t.cache('unrelated-site');
  await t.life('install');
  await t.life('activate');
  assert.equal(t.claimed(),1);
  assert.ok(t.stores.has('unrelated-site'));
  assert.ok(!t.stores.has('biocare-patient-experience-v14-20261201'));
  assert.equal(t.stores.size,2);
});

test('offline shell and assets preserve exact route and MIME', async () => {
  const t=boot();
  await t.life('install');
  t.changeRoute(()=>{throw Error('offline');});
  const html=await t.request('app.html');
  const js=await t.request('saleem.js?v=3');
  assert.equal(html.headers.get('content-type'),'text/html');
  assert.equal(js.headers.get('content-type'),'application/javascript');
  assert.equal(await js.text(),TEST_SCOPE+'saleem.js?v=3');
  for(const cache of t.stores.values()) cache.delete(TEST_SCOPE+'saleem.js?v=3');
  const missing=await t.request('saleem.js?v=3');
  assert.equal(missing.type,'error');
  assert.equal(await missing.text(),'');
});

test('sensitive, unknown versions and external URLs bypass the worker', async () => {
  const t=boot();
  for(const route of ['app.html?code=private','app.html?payment=return','app.html?open=booking','saleem.js?v=77',
    'saleem.js?v=3&foo=x','admin.html','api/patient','reports/secure','https://external.invalid/biocare/app.html','/other/app.html']) {
    assert.equal(t.request(route),undefined,route);
  }
  for(const options of [{method:'POST'},{headers:{Authorization:'secret'}},{headers:{Range:'bytes=0-1'}}]) {
    assert.equal(t.request('app.html',options),undefined);
  }
  assert.deepEqual(t.calls,[]);
});

test('online fallback cannot replace cached JS with HTML or private response', async () => {
  const t=boot();
  await t.life('install');
  t.changeRoute(()=>t.response('bad gateway','text/html',{status:503}));
  assert.equal(await (await t.request('saleem.js?v=3')).text(),TEST_SCOPE+'saleem.js?v=3');
  t.changeRoute(()=>t.response('HTML shell','text/html'));
  assert.equal(await (await t.request('saleem.js?v=3')).text(),TEST_SCOPE+'saleem.js?v=3');
  t.changeRoute(()=>t.response('current version','text/javascript',{headers:{'cache-control':'private'}}));
  assert.equal(await (await t.request('saleem.js?v=3')).text(),'current version');
  t.changeRoute(()=>{throw Error('offline');});
  assert.equal(await (await t.request('saleem.js?v=3')).text(),TEST_SCOPE+'saleem.js?v=3');
});

test('notification opens only the public app shell', async () => {
  const t=boot();
  let pending;
  t.events.get('notificationclick')({notification:{close(){}},waitUntil:p=>{pending=p;}});
  await pending;
  assert.deepEqual(t.visits,[TEST_SCOPE+'app.html']);
});

test('both patient entry points request the versioned mobile-layer fix', () => {
  for (const page of ['app.html','patient-app.html']) {
    const html = readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.match(html, /href="styles\.css\?v=11"/);
  }
});
test('Saleem launcher stays under drawer and modal; the sheet uses dynamic viewport with fallback', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  function z(name) {
    const rules = [...css.matchAll(new RegExp('(?:^|[\\n}])\\.' + name + '\\{([^{}]+)\\}', 'g'))];
    const layers = rules.flatMap(r => [...r[1].matchAll(/z-index\s*:\s*(\d+)/g)].map(m=>Number(m[1])));
    assert.equal(layers.length,1,name);
    return layers[0];
  }
  const chat = z('instant-chat-btn');
  assert.ok(chat < z('bottom-nav') && chat < z('drawer-backdrop') && chat < z('drawer') && chat < z('modal'));
  assert.match(css, /\.sheet\{[^}]*max-height:90vh;max-height:90dvh;overflow:auto;overscroll-behavior:contain;/);
});
