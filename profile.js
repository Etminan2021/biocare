// Biocare customer profile integration with Supabase profiles table.
// Loaded after app.js.
(() => {
  let profileData = null;
  let profileLoaded = null;
  let profileError = null;
  let profileLoading = null;
  const current = owner => stillPatient(owner);
  const seeingProfile = () => view === 'profile';


  profile = function () {
    if (!authUser) {
      return `<section class="section"><div class="section-head"><h2 class="under">حسابي</h2></div><div class="card"><h3>حساب العميل</h3><p class="muted">سجّل الدخول بالبريد الإلكتروني للوصول إلى حسابك.</p><button class="primary" onclick="openLogin()">تسجيل الدخول / إنشاء حساب</button></div></section>`;
    }

    if (current(profileLoading) && !current(profileLoaded)) {
      return `<section class="section"><div class="section-head"><h2 class="under">حسابي</h2></div><div class="card"><h3>جارٍ تحميل الحساب...</h3><p class="muted">يتم جلب بياناتك بشكل آمن.</p></div></section>`;
    }

    const p = current(profileLoaded) && profileData
      ? profileData
      : { full_name: '', phone: '' };
    let favorites=[];
    try{favorites=JSON.parse(localStorage.getItem('biocare_favorites')||'[]')}catch(_){favorites=[]}

    return `<section class="section"><div class="section-head"><h2 class="under">حسابي</h2></div>
      <div class="card">
        <h3>بيانات العميل</h3>
        ${current(profileError)?'<p class="notice">تعذر تحميل بيانات الحساب. لا يمكن حفظ بيانات جديدة قبل التحقق.</p><button class="secondary" onclick="retryBiocareProfile()">إعادة المحاولة</button>':''}
        <form id="profileForm" onsubmit="saveProfile(event)">
          <label for="profileName">الاسم الكامل</label>
          <input id="profileName" type="text" autocomplete="name" maxlength="120" value="${esc(p.full_name || '')}" placeholder="الاسم الكامل" style="width:100%;padding:12px;margin:8px 0 14px">

          <label for="profilePhone">رقم الجوال</label>
          <input id="profilePhone" type="tel" autocomplete="tel" maxlength="25" value="${esc(p.phone || '')}" placeholder="05xxxxxxxx" style="width:100%;padding:12px;margin:8px 0 14px" dir="ltr">

          <label>البريد الإلكتروني</label>
          <input type="email" value="${esc(authUser.email || '')}" readonly style="width:100%;padding:12px;margin:8px 0 14px;background:#f5f5f5">

          <button class="primary" type="submit" id="profileSaveBtn" ${current(profileLoaded)?'':'disabled'}>حفظ البيانات</button>
        </form>
        <p id="profileMessage" role="status" style="margin-top:12px"></p>
        <p class="micro-note">يتم حفظ الاسم ورقم الجوال في حسابك فقط، وتمنع سياسات الأمان المستخدمين الآخرين من الوصول إليها.</p>
        <div class="card" style="margin-top:12px">
          <h3>بوابة المريض</h3>
          <p class="muted">الوصول إلى التقارير الآمنة والمواعيد والطلبات المرتبطة بحسابك.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="primary" type="button" onclick="go('results')">نتائجي وتقاريري</button><button class="secondary" type="button" onclick="biocareMyOrders()">طلباتي</button><button class="secondary" type="button" onclick="showAppointments()">مواعيدي</button></div>
        </div>
        <div class="card" style="margin-top:12px"><h3>مفضلتي</h3><p class="muted">${favorites.length?`لديك ${favorites.length} تحليل أو باقة محفوظة.`:'لم تضف تحاليل أو باقات إلى المفضلة بعد.'}</p></div>
        <button class="secondary" onclick="logout()">تسجيل الخروج</button>
      </div>
    </section>`;
  };

  async function loadProfile() {
    const owner=patientIdentity();
    if (!owner || current(profileLoading) || current(profileLoaded) || current(profileError)) return;
    profileData=null;
    profileLoaded=null;
    profileError=null;
    profileLoading=owner;
    if (seeingProfile()) originalRender();

    try {
      const client=await initAuth();
      if (!current(owner)) return;
      const {data,error}=await client.from('profiles')
        .select('id,full_name,phone').eq('id',owner.id).maybeSingle();
      if (!current(owner)) return;
      if (error || (data && data.id!==owner.id)) throw Error('profile_unavailable');
      profileData=data||{id:owner.id,full_name:'',phone:''};
      profileLoaded=owner;
    } catch {
      if (current(owner)) profileError=owner;
    } finally {
      if (profileLoading===owner) profileLoading=null;
      if (current(owner) && seeingProfile()) originalRender();
    }
  }

  window.clearBiocareProfile=()=>{profileData=null;profileLoaded=null;profileError=null;profileLoading=null};
  window.retryBiocareProfile=()=>{profileError=null;loadProfile()};
  window.saveProfile = async (event) => {
    event?.preventDefault();

    if (!authUser) {
      openLogin();
      return;
    }

    const owner=patientIdentity();
    if(!current(profileLoaded)||!owner)return;
    const full_name = document.getElementById('profileName')?.value.trim() || '';
    const phone = document.getElementById('profilePhone')?.value.trim() || '';
    const msg = document.getElementById('profileMessage');
    const btn = document.getElementById('profileSaveBtn');

    if (btn) btn.disabled = true;
    if (msg) {
      msg.textContent = 'جارٍ حفظ البيانات...';
      msg.style.color = '#176744';
    }

    try {
      const client = await initAuth();
      if(!current(owner))return;
      const row = {
        id: owner.id,
        full_name,
        phone
      };

      const { error } = await client
        .from('profiles')
        .upsert(row, { onConflict: 'id' });

      if(!current(owner))return;
      if (error) throw error;

      profileData = row;
      profileLoaded = owner;

      if (msg) {
        msg.textContent = 'تم حفظ بياناتك بنجاح.';
        msg.style.color = '#176744';
      }
      toast('تم حفظ بيانات الحساب');
    } catch (error) {
      if(!current(owner))return;
      if (msg) {
        msg.textContent = 'تعذر حفظ البيانات. حاول مجددًا.';
        msg.style.color = '#b42318';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  const originalRender = render;
  render = function () {
    originalRender();
    if (view === 'profile' && authUser) loadProfile();
  };

  // Refresh the current page if the user was already on the profile view.
  if (view === 'profile') render();
})();
