import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const current=readFileSync(new URL('../saleem.js',import.meta.url),'utf8');
function renderResponse(text, {age='',pregnant=false}={}){
  const html=[];
  const elements={saleemStylesV1:{},saleemSymptoms:{value:text},saleemAge:{value:age},
    saleemPregnant:{checked:pregnant},saleemChat:{insertAdjacentHTML(_where,source){html.push(source);}}};
  const api={};
  runInNewContext(current,{
    window:api,document:{getElementById(id){return elements[id]||null;}},
    home(){return ''},view:'catalog',esc(text){return String(text);}
  });
  let prevented=false;
  api.saleemSubmit({preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  assert.equal(html.length,2);
  return html[1];
}
const urgent=[
  'ألم شديد في الصدر وضيق تنفس',
  'ألم الصدر مع ضيق نفس شديد',
  'ضيق في التنفس، وفيه ضغط في الصدر',
  'أشعر بثقل بالصدر وصعوبة في التنفس',
  'صدري يعورني وما أقدر أتنفس',
  'ألم حاد في الصدر',
  'صعوبة شديدة في التنفس',
  'Chest pressure and trouble breathing',
  'Severe pain in my chest',
  'لا أستطيع التنفس',
  'فقدان الوعي'
];
for(const phrase of urgent)test('Escalates: '+phrase,()=>{
  const response=renderResponse(phrase);
  assert.match(response,/role="alert"/);
  assert.match(response,/تقييمًا عاجلًا/);
  assert.doesNotMatch(response,/إضافة للسلة|باقة مقترحة|وصف الحالة/);
});
test('Urgent check comes before pregnancy/child pathways',()=>{
  assert.match(renderResponse(urgent[0],{age:'12',pregnant:true}),/role="alert"/);
});
for(const phrase of ['سعر تحليل CBC','هل أحتاج إلى صيام؟','مواعيد الفروع'])test('Does not escalate unrelated text: '+phrase,()=>{
  assert.doesNotMatch(renderResponse(phrase),/تقييمًا عاجلًا/);
});
