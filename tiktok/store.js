(function(){
  'use strict';
  const CART_KEY='biocare_cart',ATTRIBUTION_KEY='biocare_attribution',PAGE_SIZE=24;
  let catalog={tests:[],packages:[],testCategories:[],packageCategories:[]},kind='packages',activeCategory='الكل',visibleCount=PAGE_SIZE,cart=readCart();
  const grid=document.getElementById('productGrid'),search=document.getElementById('storeSearch'),filters=document.getElementById('quickFilters'),loadMore=document.getElementById('loadMore');

  function readCart(){try{const value=JSON.parse(localStorage.getItem(CART_KEY)||'[]');return Array.isArray(value)?value:[]}catch(_){return []}}
  function saveCart(){localStorage.setItem(CART_KEY,JSON.stringify(cart));updateCart()}
  function esc(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))}
  function price(value){return Number.isFinite(Number(value))?`${Number(value).toLocaleString('ar-SA')} ر.س`:'السعر عند الطلب'}
  function itemKey(item){return `${item.type}:${item.id}`}
  function inCart(item){return cart.some(current=>itemKey(current)===itemKey(item))}
  function currentItems(){return kind==='packages'?catalog.packages:catalog.tests}
  function categories(){return kind==='packages'?catalog.packageCategories:catalog.testCategories}
  function normalizedCategory(value){return /^(profile|profiles)$/i.test(String(value||'').trim())?'باقات الفحوصات':String(value||'')}

  function captureAttribution(){
    const params=new URLSearchParams(location.search);
    const data={source:'tiktok',medium:params.get('utm_medium')||'social',campaign:params.get('utm_campaign')||'tiktok_store',content:params.get('utm_content')||'',landing:location.pathname,first_seen:new Date().toISOString()};
    try{const existing=JSON.parse(localStorage.getItem(ATTRIBUTION_KEY)||'null');localStorage.setItem(ATTRIBUTION_KEY,JSON.stringify(existing&&existing.source?existing:data));localStorage.setItem('biocare_last_attribution',JSON.stringify({...data,last_seen:new Date().toISOString()}))}catch(_){localStorage.setItem(ATTRIBUTION_KEY,JSON.stringify(data))}
  }
  function renderFilters(){
    const values=['الكل',...new Set(categories().map(normalizedCategory).filter(Boolean))];
    filters.innerHTML=values.map(value=>`<button type="button" class="filter-chip ${value===activeCategory?'is-active':''}" data-category="${esc(value)}">${esc(value)}</button>`).join('');
    filters.querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>{activeCategory=button.dataset.category;visibleCount=PAGE_SIZE;renderFilters();renderProducts()}));
  }
  function filteredItems(){
    const q=search.value.trim().toLowerCase();
    return currentItems().filter(item=>{const category=normalizedCategory(item.category),categoryMatch=activeCategory==='الكل'||category===activeCategory,text=[item.name,item.en,item.code,item.description,item.category,...(item.components||[])].filter(Boolean).join(' ').toLowerCase();return categoryMatch&&(!q||text.includes(q))});
  }
  function product(item){
    const type=kind==='packages'?'package':'test',id=type==='package'?item.id:item.code,cartItem={type,id,name:item.name,price:item.price},added=inCart(cartItem),meta=type==='package'?(item.fasting||`${item.count||''} تحليل`):(item.en&&item.en!==item.name?item.en:'تحليل مخبري');
    return `<article class="product-card"><span class="product-label">${esc(normalizedCategory(item.category))}</span><h3>${esc(item.name)}</h3><div class="product-meta">${esc(meta)}</div><div class="product-bottom"><strong class="price">${price(item.price)}</strong><button type="button" class="add-button ${added?'is-added':''}" data-type="${type}" data-id="${encodeURIComponent(id)}" aria-label="${added?'إزالة من السلة':'إضافة إلى السلة'}">${added?'✓':'+'}</button></div></article>`;
  }
  function renderProducts(){
    const items=filteredItems();
    document.getElementById('resultCount').textContent=`${items.length.toLocaleString('ar-SA')} ${kind==='packages'?'باقة':'تحليل'}`;
    grid.innerHTML=items.length?items.slice(0,visibleCount).map(product).join(''):'<div class="empty">لم نجد نتائج مطابقة. جرّب كلمة بحث أخرى.</div>';
    loadMore.hidden=items.length<=visibleCount;
    grid.querySelectorAll('.add-button').forEach(button=>button.addEventListener('click',()=>toggleItem(button.dataset.type,decodeURIComponent(button.dataset.id))));
  }
  function toggleItem(type,id){
    const source=type==='package'?catalog.packages.find(item=>item.id===id):catalog.tests.find(item=>item.code===id);if(!source)return;
    const candidate={type,id,name:source.name,price:source.price},index=cart.findIndex(item=>itemKey(item)===itemKey(candidate));
    if(index>=0){cart.splice(index,1);showToast('تمت الإزالة من السلة')}else{cart.push(candidate);showToast('تمت الإضافة إلى السلة')}
    saveCart();renderProducts();
  }
  function updateCart(){
    const total=cart.filter(item=>Number.isFinite(Number(item.price))).reduce((sum,item)=>sum+Number(item.price),0),totalText=price(total);
    document.getElementById('headerCartCount').textContent=cart.length;document.getElementById('floatingCount').textContent=cart.length;document.getElementById('floatingTotal').textContent=totalText;document.getElementById('floatingCart').hidden=cart.length===0;document.getElementById('cartTotal').textContent=totalText;document.getElementById('checkoutButton').disabled=cart.length===0;
    document.getElementById('cartItems').innerHTML=cart.length?cart.map((item,index)=>`<div class="cart-item"><div><strong>${esc(item.name)}</strong><small>${item.type==='package'?'باقة':'تحليل'} — ${price(item.price)}</small></div><button type="button" class="remove-item" data-index="${index}">حذف</button></div>`).join(''):'<div class="cart-empty">السلة فارغة حاليًا.</div>';
    document.querySelectorAll('.remove-item').forEach(button=>button.addEventListener('click',()=>{cart.splice(Number(button.dataset.index),1);saveCart();renderProducts()}));
  }
  function openCart(){document.getElementById('cartPanel').hidden=false;document.body.style.overflow='hidden';updateCart()}
  function closeCart(){document.getElementById('cartPanel').hidden=true;document.body.style.overflow=''}
  function showToast(message){const toast=document.getElementById('toast');toast.textContent=message;toast.classList.add('is-visible');clearTimeout(showToast.timer);showToast.timer=setTimeout(()=>toast.classList.remove('is-visible'),1600)}
  function checkout(){captureAttribution();localStorage.setItem('biocare_checkout_source','tiktok');location.href='https://app.biocaredx.com/?source=tiktok&open=booking'}

  document.querySelectorAll('.tab').forEach(button=>button.addEventListener('click',()=>{kind=button.dataset.kind;activeCategory='الكل';visibleCount=PAGE_SIZE;document.querySelectorAll('.tab').forEach(tab=>{const active=tab===button;tab.classList.toggle('is-active',active);tab.setAttribute('aria-selected',String(active))});renderFilters();renderProducts()}));
  search.addEventListener('input',()=>{visibleCount=PAGE_SIZE;renderProducts()});loadMore.addEventListener('click',()=>{visibleCount+=PAGE_SIZE;renderProducts()});
  ['headerCart','floatingCart'].forEach(id=>document.getElementById(id).addEventListener('click',openCart));['closeCart','closeCartBackdrop'].forEach(id=>document.getElementById(id).addEventListener('click',closeCart));document.getElementById('checkoutButton').addEventListener('click',checkout);document.addEventListener('keydown',event=>{if(event.key==='Escape')closeCart()});
  captureAttribution();updateCart();
  window.BIOCARE_CATALOG_READY.then(value=>{catalog=value||catalog;renderFilters();renderProducts()}).catch(()=>{grid.innerHTML='<div class="empty">تعذر تحميل الكتالوج. حدّث الصفحة وحاول مجددًا.</div>';document.getElementById('resultCount').textContent='تعذر التحميل'});
})();
