// Admin tab «العملاء»: every registered customer (served or not), and promotional messages to them.
// Uses the helpers from admin.js (act, toast, dt, $$, esc, api, fmt) at call time.
(() => {
  const STATUS = { served: ['تمت خدمته', 'yes'], in_progress: ['طلبه قيد التنفيذ', 'warn'], none: ['لم تتم خدمته', ''] };
  const AUDIENCE = { all: 'كل العملاء', served: 'من تمت خدمتهم', in_progress: 'من طلباتهم قيد التنفيذ', none: 'من لم تتم خدمتهم', selected: 'العملاء المحددون في الجدول' };
  const consent = c => c.optedOut ? ['متوقفة', 'no'] : c.consented ? ['مشترك', 'yes'] : ['لم يوافق', ''];
  const latin = s => String(s || '').toLowerCase().replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660);
  // WhatsApp opens on this device with the text ready; nothing is sent automatically
  const waLink = (c, body) => `https://wa.me/${encodeURIComponent(c.phone)}?text=${encodeURIComponent(body.replace(/\{name\}|\{الاسم\}/g, c.name || ''))}`;

  function download(rows) {
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };   // no spreadsheet formulas from customer input
    const head = ['الاسم', 'الجوال', 'البريد', 'تاريخ التسجيل', 'الحالة', 'الطلبات', 'الحجوزات', 'المناسبات', 'المدفوع', 'الرسائل الترويجية'];
    const lines = [head, ...rows.map(c => [c.name, c.phone, c.email, String(c.created_at).slice(0, 10), STATUS[c.status][0], c.orders, c.bookings, c.events, c.spent, consent(c)[0]])];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.map(l => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })); a.download = 'customers.csv'; a.click(); URL.revokeObjectURL(a.href);
  }

  async function view(pane) {
    const root = document.createElement('div'); pane.replaceChildren(root);      // own node: the admin pane is reused by other tabs
    let data = await api('/api/admin/customers'), filter = '', query = '', picked = new Set();
    const send = data.canMessage;
    const shown = () => data.customers.filter(c => (!filter || c.status === filter) && (!query || latin(`${c.name} ${c.phone} ${c.email}`).includes(latin(query))));
    const count = s => data.customers.filter(c => c.status === s).length;

    root.innerHTML = `<div class="panel"><div class="cm-head"><div><h3>العملاء المسجلون</h3><p class="hint">كل من سجّل في المنصة، سواء تمت خدمته أم لم تتم.</p></div><button type="button" class="btn out sm" data-csv>تنزيل القائمة (CSV)</button></div>
<div class="stats">${[['', 'كل العملاء', data.customers.length], ...Object.entries(STATUS).map(([k, [t]]) => [k, t, count(k)])].map(([k, t, n]) => `<button type="button" class="stat" data-f="${k}" aria-pressed="${k === ''}"><b>${n}</b>${t}</button>`).join('')}</div>
<div class="bar"><input data-q placeholder="بحث بالاسم أو الجوال أو البريد"></div><div data-list class="tscroll"></div></div>
${send ? `<div class="panel" data-compose><h3>رسالة ترويجية</h3><p class="hint">تُرسل بالبريد إلى من وافقوا على استلام العروض عند التسجيل أو من حسابهم، وفي أسفل كل رسالة رابط لإيقافها.</p>
<label class="f">من تصلهم الرسالة<select data-aud>${Object.entries(AUDIENCE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
<p data-reach></p>
<label class="f">عنوان الرسالة<input data-subject maxlength="150"></label>
<label class="f">نص الرسالة <small>(اكتب {الاسم} ليظهر اسم العميل)</small><textarea data-body rows="6" maxlength="5000"></textarea></label>
<div class="row"><button type="button" class="btn dark" data-send>إرسال بالبريد</button><button type="button" class="btn out" data-test>إرسال نسخة تجريبية إلى بريدي</button><button type="button" class="btn out" data-wa>روابط واتساب (إرسال يدوي)</button></div>
<p class="err" data-err></p><div data-walist></div></div><div class="panel" data-history></div>` : ''}`;

    const $1 = s => root.querySelector(s);
    const list = () => {
      const rows = shown();
      $1('[data-list]').innerHTML = rows.length ? `<table class="tbl"><tr>${send ? '<th><input type="checkbox" data-all aria-label="تحديد الكل"></th>' : ''}<th>الاسم</th><th>الجوال</th><th>البريد</th><th>التسجيل</th><th>الحالة</th><th>الطلبات</th><th>الحجوزات</th><th>المناسبات</th><th>المدفوع</th><th>الرسائل الترويجية</th></tr>${rows.map(c => { const [t, k] = STATUS[c.status]; return `<tr>
${send ? `<td><input type="checkbox" data-pick="${c.id}" ${picked.has(c.id) ? 'checked' : ''} aria-label="تحديد"></td>` : ''}<td data-notr>${esc(c.name || '—')}</td><td dir="ltr">${esc(c.phone || '—')}</td><td dir="ltr">${esc(c.email || '—')}</td><td>${dt(c.created_at)}</td>
<td><span class="badge ${k}">${t}</span></td><td>${c.orders}</td><td>${c.bookings}</td><td>${c.events}</td><td>${fmt(c.spent)}</td>
<td><span class="badge ${consent(c)[1]}">${consent(c)[0]}</span> ${send && (c.consented || c.optedOut) && !(c.optedOut && c.optedOutBy === 'customer') ? `<button type="button" class="btn out sm" data-opt="${c.id}">${c.optedOut ? 'استئناف' : 'إيقاف'}</button>` : ''}</td></tr>`; }).join('')}</table>` : '<p>لا يوجد عملاء مطابقون.</p>';
      reach();
    };
    const targets = () => { const a = $1('[data-aud]').value; return data.customers.filter(c => c.consented && !c.optedOut && (a === 'all' || (a === 'selected' ? picked.has(c.id) : c.status === a))); };
    function reach() {
      if (!send) return;
      const t = targets();
      $1('[data-reach]').innerHTML = `<span class="badge">بالبريد: ${t.filter(c => c.email).length}</span> <span class="badge">لديهم جوال (واتساب يدوي): ${t.filter(c => c.phone).length}</span>`;
    }
    async function history() {
      if (!send) return;
      let h; try { h = await api('/api/admin/customers/campaigns'); } catch { return; }
      $1('[data-send]').disabled = $1('[data-test]').disabled = !h.emailReady;
      $1('[data-history]').innerHTML = `<h3>الرسائل السابقة</h3>${h.emailReady ? '' : '<p class="err">البريد غير مهيأ على الخادم، ويبقى الإرسال اليدوي عبر واتساب متاحاً.</p>'}${h.campaigns.length ? `<button type="button" class="btn out sm" data-refresh>تحديث</button><table class="tbl"><tr><th>التاريخ</th><th>العنوان</th><th>الفئة</th><th>المستلمون</th><th>أُرسلت</th><th>بالانتظار</th><th>تعذرت</th><th>تُخطّيت</th></tr>${h.campaigns.map(c => `<tr><td>${dt(c.created_at)}</td><td data-notr>${esc(c.subject)}</td><td>${AUDIENCE[c.audience] || c.audience}</td><td>${c.total}</td><td>${c.sent}</td><td>${c.queued}</td><td>${c.failed}${c.error ? `<br><small dir="ltr">${esc(c.error)}</small>` : ''}</td><td>${c.skipped}</td></tr>`).join('')}</table>` : '<p>لم تُرسل رسائل بعد.</p>'}`;
    }
    const fields = () => ({ subject: $1('[data-subject]').value.trim(), body: $1('[data-body]').value.trim() });
    const fail = x => { $1('[data-err]').textContent = x; };

    root.addEventListener('input', e => { if (e.target.matches('[data-q]')) { query = e.target.value; list(); } });
    root.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.pick) { t.checked ? picked.add(+t.dataset.pick) : picked.delete(+t.dataset.pick); reach(); }
      if (t.matches('[data-all]')) { shown().forEach(c => t.checked ? picked.add(c.id) : picked.delete(c.id)); list(); }
      if (t.matches('[data-aud]')) { reach(); $1('[data-walist]').innerHTML = ''; }
    });
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.f !== undefined) { filter = b.dataset.f; root.querySelectorAll('[data-f]').forEach(x => x.setAttribute('aria-pressed', x === b)); return list(); }
      if (b.dataset.csv !== undefined) return download(shown());
      if (b.dataset.refresh !== undefined) return history();
      if (b.dataset.opt) {
        const c = data.customers.find(x => x.id === +b.dataset.opt);
        if (await act(() => api(`/api/admin/customers/${c.id}/opt-out`, 'POST', { optOut: !c.optedOut }), 'تم')) { data = await api('/api/admin/customers'); list(); }
        return;
      }
      if (!send) return;
      fail('');
      const m = fields();
      if (b.dataset.wa !== undefined) {
        if (m.body.length < 10) return fail('اكتب نص الرسالة أولاً');
        const t = targets().filter(c => c.phone);
        $1('[data-walist]').innerHTML = t.length ? `<p class="hint">اضغط على كل اسم لفتح واتساب والنص جاهز، ثم أرسل منه.</p>${t.map(c => `<a class="btn out sm" target="_blank" rel="noopener" href="${esc(waLink(c, m.body))}"><i class="fa-brands fa-whatsapp"></i> <span data-notr>${esc(c.name || c.phone)}</span></a> `).join('')}` : '<p>لا يوجد عملاء وافقوا على الرسائل ولديهم جوال ضمن هذا الاختيار.</p>';
        return;
      }
      if (m.subject.length < 3 || m.body.length < 10) return fail('اكتب عنوان الرسالة ونصها');
      if (b.dataset.test !== undefined) {
        b.disabled = true;
        try { const r = await api('/api/admin/customers/campaigns/test', 'POST', m); toast('أُرسلت النسخة التجريبية'); fail(''); $1('[data-err]').textContent = r.to; } catch (x) { fail(x.message); }
        b.disabled = false; return;
      }
      if (b.dataset.send !== undefined) {
        const n = targets().filter(c => c.email).length;
        if (!n) return fail('لا يوجد عملاء لديهم بريد ووافقوا على الرسائل ضمن هذا الاختيار');
        if (!confirm(`إرسال «${m.subject}» إلى ${n} عميل؟`)) return;
        b.disabled = true;
        try {
          const r = await api('/api/admin/customers/campaigns', 'POST', { ...m, audience: $1('[data-aud]').value, ids: [...picked] });
          toast(`بدأ الإرسال إلى ${r.recipients} عميل`); $1('[data-subject]').value = ''; $1('[data-body]').value = ''; await history();
        } catch (x) { fail(x.message); }
        b.disabled = false;
      }
    });

    list(); await history();
  }

  window.AdminCustomers = view;
})();
