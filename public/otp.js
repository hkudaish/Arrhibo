// One-time-code sign-in with a phone number (code by WhatsApp) OR an e-mail (code by e-mail): identifier -> 6-digit code -> in.
// New identifiers add a few details after the code.
//   otpLogin(el, { purpose: 'host' | 'vendor' | 'admin', categories?, onDone(result) })
//   linkContact(el, { role, onDone })   - signed in: verify the other identifier (e-mail or phone) so both work from then on
(() => {
  const RESEND = 60;
  // Google Identity Services: loaded once, and only when the server has a client id.
  let gis;
  const google_ = () => gis || (gis = api('/api/auth/providers').then(p => !p.google ? null : new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client?hl=' + (document.documentElement.lang || 'ar'); s.async = true;
    s.onload = () => ok(p.google); s.onerror = no; document.head.appendChild(s);
  })).catch(() => null));
  window.otpLogin = (el, { purpose = 'host', categories = [], onDone }) => {
    let phone = '', channel = 'whatsapp', timer, left = 0;           // `phone` holds whatever the person typed: a number or an e-mail
    const say = (m, ok) => { const e = el.querySelector('[data-msg]'); if (e) { e.textContent = m || ''; e.className = ok ? 'hint' : 'err'; } };
    const AD = v => String(v).replace(/[\u0660-\u0669]/g, d => d.charCodeAt(0) - 0x660).replace(/[\u06F0-\u06F9]/g, d => d.charCodeAt(0) - 0x6F0);   // Arabic-Indic digits -> 0-9
    const checkId = raw => {   // -> { ok, value } | { ok:false, msg }
      const v = AD(raw).trim();
      if (v.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 120 ? { ok: true, value: v.toLowerCase() } : { ok: false, msg: 'أدخل بريداً إلكترونياً صحيحاً (مثال: name@example.com)' };
      return v.replace(/\D/g, '').length >= 9 ? { ok: true, value: v } : { ok: false, msg: 'أدخل رقم جوالك (مثال: 05xxxxxxxx) أو بريدك الإلكتروني' };
    };
    const busy = (b, on) => { if (b) { b.disabled = on; b.classList.toggle('loading', on); } };
    const tick = () => { const b = el.querySelector('[data-resend]'); if (!b) return clearInterval(timer); b.disabled = left > 0; b.textContent = left > 0 ? `إعادة الإرسال بعد ${left} ث` : 'إعادة إرسال الرمز'; if (left <= 0) clearInterval(timer); left--; };
    const countdown = n => { left = n; clearInterval(timer); tick(); timer = setInterval(tick, 1000); };

    function stepPhone() {
      clearInterval(timer);
      el.innerHTML = `<form data-f autocomplete="on" novalidate><label class="f">رقم الجوال أو البريد الإلكتروني<input name="phone" type="text" inputmode="email" autocomplete="username" dir="ltr" autocapitalize="none" spellcheck="false" placeholder="05xxxxxxxx أو name@example.com" value="${esc(phone)}" autofocus></label>
<button class="btn dark wide">إرسال رمز التحقق</button><p data-msg class="err"></p><p class="hint">سيصلك رمز من 6 أرقام على واتساب إن أدخلت رقم جوال، أو على بريدك الإلكتروني. بالمتابعة توافق على <a href="/terms">الشروط</a> و<a href="/privacy">الخصوصية</a>.</p></form>`;
      googleButton();
      el.querySelector('[data-f]').onsubmit = async e => { e.preventDefault(); const v = checkId(e.target.phone.value); if (!v.ok) { say(v.msg); e.target.phone.focus(); return; } phone = v.value; await send(e.submitter); };
    }
    // "Sign in with Google" under the form. A new partner is asked for the business details, then the same token is sent again.
    async function googleButton() {
      const id = await google_(), form = el.querySelector('[data-f]');
      if (!id || !form || !window.google) return;
      const box = document.createElement('div'); box.className = 'glogin';
      box.innerHTML = '<p class="hint glogin-or">أو</p><div data-g></div><p class="err" data-gmsg></p>';
      form.after(box);
      const gsay = m => { box.querySelector('[data-gmsg]').textContent = m || ''; };
      const finish = async body => {
        const r = await api('/api/auth/google', 'POST', body);
        if (r.needDetails) return googleDetails(body, r);
        onDone ? onDone(r) : location.reload();
      };
      google.accounts.id.initialize({ client_id: id, callback: async c => { gsay(''); try { await finish({ credential: c.credential, purpose, ref: (document.cookie.match(/ref=([^;]+)/) || [])[1] }); } catch (x) { gsay(x.message); } } });
      google.accounts.id.renderButton(box.querySelector('[data-g]'), { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', locale: document.documentElement.lang || 'ar', width: Math.min(360, box.clientWidth || 320) });
    }
    function googleDetails(body, first) {
      const need = first.needDetails;
      el.innerHTML = `<form data-f novalidate><div data-extra></div><button class="btn dark wide" data-go></button><p data-msg class="err"></p></form>`;
      details(need);
      el.querySelector('[data-extra] .hint').textContent = 'حسابك جديد — أكمل بياناتك لإنشاء الحساب.';
      el.querySelector('[data-extra] [name=name]').value = first.suggestedName || '';
      el.querySelector('[data-f]').onsubmit = async e => { e.preventDefault(); const ex = el.querySelector('[data-extra]'), name = ex.querySelector('[name=name]').value.trim(), cat = ex.querySelector('[name=category]'), city = ex.querySelector('[name=city]');
        if (!name || (cat && !cat.value)) { say('أكمل بياناتك'); return; }
        if (!accepted()) { say(NEED_TERMS); return; }
        busy(el.querySelector('[data-go]'), true); say('');
        try { const r = await api('/api/auth/google', 'POST', { ...body, name, terms: true, marketing: agreed(), vendor: { name, category: cat && cat.value, city: city && city.value } }); if (r.needDetails) { say('أكمل بياناتك'); return; } onDone ? onDone(r) : location.reload(); }
        catch (x) { say(x.message); } finally { busy(el.querySelector('[data-go]'), false); } };
    }
    async function send(btn) {
      busy(btn, true); say('');
      try { stepCode(await api('/api/otp/request', 'POST', { identifier: phone, purpose })); } catch (x) { say(x.message); } finally { busy(btn, false); }
    }
    function stepCode(r) {
      channel = r.channel || (phone.includes('@') ? 'email' : 'whatsapp');
      el.innerHTML = `<form data-f novalidate><p>أرسلنا رمز التحقق ${channel === 'email' ? 'إلى بريدك الإلكتروني' : 'على واتساب إلى'} <b dir="ltr">${esc(phone)}</b> <button type="button" class="more" data-change>${channel === 'email' ? 'تغيير البريد' : 'تغيير الرقم'}</button></p>${channel === 'email' ? '<p class="hint">إن لم تجده، تفقّد البريد غير الهام (Spam).</p>' : ''}
<label class="f">رمز التحقق<input name="code" class="otpin" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" placeholder="اكتب الرمز المكوّن من 6 أرقام" autofocus></label>
<div data-extra></div><button class="btn dark wide" data-go>تأكيد ودخول</button><p data-msg class="err"></p>
<button type="button" class="more" data-resend disabled></button>${r.devCode ? `<p class="hint">وضع التطوير — رمزك: <b dir="ltr">${esc(r.devCode)}</b></p>` : ''}</form>`;
      const f = el.querySelector('[data-f]'), inp = f.code;
      if (r.devCode) inp.value = r.devCode;
      countdown(r.resendIn || RESEND);
      el.querySelector('[data-change]').onclick = stepPhone;
      el.querySelector('[data-resend]').onclick = async e => { busy(e.target, true); try { const n = await api('/api/otp/request', 'POST', { identifier: phone, purpose }); if (n.devCode) inp.value = n.devCode; countdown(n.resendIn || RESEND); say('أُرسل رمز جديد', true); } catch (x) { say(x.message); } };
      inp.oninput = () => { inp.value = AD(inp.value).replace(/\D/g, '').slice(0, 6); say(''); if (inp.value.length === 6 && !el.querySelector('[data-extra]').children.length) f.requestSubmit(); };
      f.onsubmit = async e => { e.preventDefault(); if (inp.value.length !== 6) { say('أدخل رمز التحقق المكوّن من 6 أرقام الذي وصلك'); inp.focus(); return; } busy(el.querySelector('[data-go]'), true); say('');
        const body = { identifier: phone, purpose, code: inp.value, terms: accepted(), marketing: agreed(), ref: (document.cookie.match(/ref=([^;]+)/) || [])[1] };
        const ex = el.querySelector('[data-extra]'); if (ex.children.length) { const miss = [...ex.querySelectorAll('input[name],select[name]')].find(i => !i.value.trim()); if (miss) { say('أكمل بياناتك: ' + (miss.closest('label') ? miss.closest('label').firstChild.textContent.trim() : '')); busy(el.querySelector('[data-go]'), false); miss.focus(); return; } if (!accepted()) { say(NEED_TERMS); busy(el.querySelector('[data-go]'), false); ex.querySelector('[name=terms]').focus(); return; } body.name = ex.querySelector('[name=name]').value; if (purpose === 'vendor') body.vendor = { name: body.name, category: ex.querySelector('[name=category]').value, city: ex.querySelector('[name=city]').value }; }
        try {
          const r = await api('/api/otp/verify', 'POST', body);
          if (r.needDetails) { details(r.needDetails); busy(el.querySelector('[data-go]'), false); return; }
          clearInterval(timer); onDone ? onDone(r) : location.reload();
        } catch (x) { say(x.message); busy(el.querySelector('[data-go]'), false); inp.select(); } };
    }
    const agreed = () => !!el.querySelector('[name=marketing]:checked');
    const accepted = () => !!el.querySelector('[name=terms]:checked');
    const NEED_TERMS = 'يجب الموافقة على الشروط والأحكام لإكمال التسجيل';
    // the terms open over the form, so what was typed stays
    async function readDoc(which, opener) {
      const mask = document.createElement('div'); mask.className = 'mask';
      mask.innerHTML = '<div class="dlg legaldlg" role="dialog" aria-modal="true"><div class="dh"><span></span><button type="button" class="btn dark sm" data-x>إغلاق</button></div><div data-body><p class="hint">جارٍ التحميل…</p></div></div>';
      const close = () => { document.removeEventListener('keydown', esc_); mask.remove(); opener.focus(); };
      const esc_ = e => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', esc_);
      mask.onclick = e => { if (e.target === mask || e.target.closest('[data-x]')) close(); };
      document.body.appendChild(mask); mask.querySelector('[data-x]').focus();
      const box = mask.querySelector('[data-body]');
      try {
        const r = await fetch('/' + which); if (!r.ok) throw new Error();
        const doc = new DOMParser().parseFromString(await r.text(), 'text/html').querySelector('.legal');
        doc.querySelector('.chips').remove(); box.replaceChildren(document.adoptNode(doc));
      } catch { box.innerHTML = `<p class="err">تعذر عرض النص هنا. <a href="/${which}" target="_blank" rel="noopener">افتحه في صفحة جديدة</a></p>`; }
    }
    function details(need) {
      const ex = el.querySelector('[data-extra]'); el.querySelector('[data-go]').textContent = 'إكمال التسجيل';
      ex.innerHTML = `<p class="hint">${phone.includes('@') ? 'بريدك' : 'رقمك'} جديد — أكمل بياناتك لإنشاء الحساب.</p><label class="f">${purpose === 'vendor' ? 'اسم النشاط / المتجر' : 'الاسم'}<input name="name" required autofocus></label>
${need.includes('category') ? `<label class="f">التصنيف<select name="category" required><option value="">اختر التصنيف</option>${categories.map(c => `<option value="${esc(c.slug)}">${esc(c.label)}</option>`).join('')}</select></label>` : ''}${need.includes('city') ? '<label class="f">المدينة<input name="city"></label>' : ''}${purpose === 'host' ? '<label class="agree"><input type="checkbox" name="marketing"> أوافق على استلام العروض والرسائل الترويجية (اختياري، ويمكن إيقافها في أي وقت)</label>' : ''}<label class="agree"><input type="checkbox" name="terms" required><span>أوافق على <a href="/terms" target="_blank" data-doc="terms">الشروط والأحكام</a>${purpose === 'vendor' ? ' و<a href="/vendor-terms" target="_blank" data-doc="vendor-terms">شروط الموردين</a>' : ''}، واطلعت على <a href="/privacy" target="_blank" data-doc="privacy">سياسة الخصوصية</a></span></label>`;
      ex.querySelector('[name=terms]').onchange = () => say('');
      ex.querySelectorAll('[data-doc]').forEach(a => a.onclick = e => { e.preventDefault(); readDoc(a.dataset.doc, a); });
      // required choice first, the optional one after it
      const opt = ex.querySelector('[name=marketing]'); if (opt) ex.appendChild(opt.closest('label'));
      ex.querySelector('[name=name]').focus();
    }
    stepPhone();
  };

  // Signed-in people add the identifier they signed up without. Renders nothing when both are already verified.
  window.linkContact = async (el, { role = 'host', onDone } = {}) => {
    if (role === 'vendor') return;                                   // vendor phone / e-mail live in the vendor profile form
    const me = await api('/api/auth/me'), a = role === 'host' ? me.user : me.admin;
    if (!a) return;
    const want = !a.email ? 'email' : !a.phone ? 'phone' : null; if (!want) { el.innerHTML = ''; return; }
    const AD = v => String(v).replace(/[\u0660-\u0669]/g, d => d.charCodeAt(0) - 0x660).replace(/[\u06F0-\u06F9]/g, d => d.charCodeAt(0) - 0x6F0);
    const L = want === 'email' ? { t: 'أضف بريدك الإلكتروني', p: 'name@example.com', d: 'لتتمكن من الدخول به أيضاً.' } : { t: 'أضف رقم جوالك', p: '05xxxxxxxx', d: 'لتتمكن من الدخول به أيضاً واستلام تحديثات الطلبات على واتساب.' };
    let value = '';
    const say = (m, ok) => { const e = el.querySelector('[data-msg]'); if (e) { e.textContent = m || ''; e.className = ok ? 'hint' : 'err'; } };
    const step1 = () => {
      el.innerHTML = `<form class="panel" data-f novalidate><h4>${L.t}</h4><p class="hint">${L.d} سنرسل رمز تحقق إليه.</p><div class="row"><input name="v" type="text" dir="ltr" inputmode="${want === 'email' ? 'email' : 'tel'}" placeholder="${L.p}" required><button class="btn dark sm">إرسال الرمز</button></div><p data-msg class="err"></p></form>`;
      el.querySelector('[data-f]').onsubmit = async e => { e.preventDefault(); value = AD(e.target.v.value).trim(); const b = e.submitter; b.disabled = true; say('');
        try { step2(await api('/api/auth/link/request', 'POST', { role, identifier: value })); } catch (x) { say(x.message); } finally { b.disabled = false; } };
    };
    const step2 = r => {
      el.innerHTML = `<form class="panel" data-f novalidate><h4>${L.t}</h4><p class="hint">أرسلنا رمزاً إلى <b dir="ltr">${esc(value)}</b>.</p><div class="row"><input name="c" class="otpin" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" placeholder="الرمز المكوّن من 6 أرقام" value="${esc(r.devCode || '')}"><button class="btn dark sm">تأكيد</button> <button type="button" class="more" data-back>تغيير</button></div><p data-msg class="err"></p></form>`;
      el.querySelector('[data-back]').onclick = step1;
      el.querySelector('[data-f]').onsubmit = async e => { e.preventDefault(); const b = e.submitter; b.disabled = true; say('');
        try { await api('/api/auth/link/verify', 'POST', { role, identifier: value, code: AD(e.target.c.value).replace(/\D/g, '') }); el.innerHTML = '<p><span class="badge yes">تم الربط ✓</span></p>'; onDone && onDone(); } catch (x) { say(x.message); b.disabled = false; } };
    };
    step1();
  };
})();
