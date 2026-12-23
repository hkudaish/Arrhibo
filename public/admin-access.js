// Admin tabs for access control: users & roles, vendors (registration review), audit log, and the staff notification box.
// Uses the helpers from admin.js (act, toast, dt, $$, esc, api) at call time. The server enforces every rule; this only hides
// what would be refused anyway.
(() => {
  const el = id => document.getElementById(id);
  const checked = (root, name) => [...root.querySelectorAll(`input[name="${name}"]:checked`)].map(i => i.value);
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(label)}</option>`;
  const field = (name, label, value = '', type = 'text', extra = '') => `<label class="f">${label}<input name="${name}" type="${type}" value="${esc(value ?? '')}" ${extra}></label>`;

  // a dialog that stays open when saving fails, so nothing typed is lost
  function dialog(title, html, onSave) {
    const m = el('modal'); m.innerHTML = `<div class="mask"><div class="dlg"><div class="dh"><h3>${esc(title)}</h3><button type="button" class="btn out sm" data-x>إغلاق</button></div><form novalidate>${html}${onSave ? '<button class="btn dark">حفظ</button>' : ''}<p class="err" data-err></p></form></div></div>`;
    const f = m.querySelector('form'), close = () => { m.innerHTML = ''; };
    m.querySelector('[data-x]').onclick = close;
    f.onsubmit = async e => { e.preventDefault(); if (!onSave) return; try { await onSave(f); close(); toast('تم الحفظ'); } catch (x) { f.querySelector('[data-err]').textContent = x.message; } };
    return { form: f, close };
  }

  // permission checkboxes grouped by area; `mine` = what the signed-in person may hand out
  function permGrid(catalog, on, mine, name = 'perm', sys = false) {
    const groups = {}; for (const p of catalog) (groups[p.group] ||= []).push(p);
    return `<div class="permgrid">${Object.entries(groups).map(([g, list]) => `<fieldset><legend>${esc(g)}</legend>${list.map(p => `<label><input type="checkbox" name="${name}" value="${p.key}" ${on.includes(p.key) ? 'checked' : ''} ${mine.includes(p.key) && (!p.systemOnly || sys) ? '' : 'disabled'}> <span>${esc(p.label)}</span>${p.systemOnly ? ` <small>(${sys ? 'حساسة: يمنحها مدير النظام فقط' : 'لمدير النظام فقط'})</small>` : ''}</label>`).join('')}</fieldset>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------- users and roles
  async function users() {
    const draw = d => {
      const can = p => d.myPermissions.includes(p), P = el('pane');
      P.innerHTML = `<div class="panel"><div class="cm-head"><div><h3>المستخدمون</h3><p class="hint">يدخل المستخدم برمز تحقق يصل إلى جواله أو بريده المسجّل هنا. لا يمكن لأحد تعديل حساب بمستواه أو أعلى منه (عدا مدير النظام)، ولا منح صلاحيات لا يملكها.</p></div>${can('users.manage') ? '<button class="btn dark sm" id="uadd">+ إضافة مشرف أو مستخدم</button>' : ''}</div>
        <table class="tbl"><tr><th>الاسم</th><th>الجوال</th><th>البريد</th><th>الدور</th><th>الحالة</th><th>مناسبات مسندة</th><th>آخر دخول</th><th></th></tr>${d.admins.map(a => `<tr>
          <td data-notr>${esc(a.name || '—')} ${a.id === d.me ? '<span class="badge yes">أنت</span>' : ''}</td><td dir="ltr">${esc(a.phone || '—')}</td><td dir="ltr">${esc(a.email || '—')}</td>
          <td>${esc(a.role_name)}${a.grants.length || a.denies.length ? ' <span class="badge warn">صلاحيات مخصصة</span>' : ''}</td><td>${a.is_active ? '<span class="badge yes">مفعّل</span>' : '<span class="badge no">معطّل</span>'}</td><td>${a.open_cases || '—'}</td><td>${dt(a.last_login_at)}</td>
          <td class="acts">${a.manageable && can('users.manage') ? `<button class="btn out sm" data-ue="${a.id}">تعديل الدور والصلاحيات</button>${a.id === d.me ? '' : `<button class="btn out sm" data-ut="${a.id}">${a.is_active ? 'تعطيل' : 'تفعيل'}</button><button class="btn out sm" data-ud="${a.id}">حذف</button>`}` : ''}</td></tr>`).join('')}</table></div>
        <div class="panel"><div class="cm-head"><div><h3>الأدوار والصلاحيات</h3><p class="hint">كلما ارتفع المستوى زادت المرتبة الإدارية. يمكنك إنشاء أدوار بمستوى أقل من مستواك.</p></div>${can('roles.manage') ? '<button class="btn dark sm" id="radd">+ دور جديد</button>' : ''}</div>
        <table class="tbl"><tr><th>الدور</th><th>المستوى</th><th>عدد الصلاحيات</th><th>المستخدمون</th><th></th></tr>${d.roles.map(r => `<tr><td><b>${esc(r.name)}</b>${r.description ? `<br><small>${esc(r.description)}</small>` : ''}</td><td>${r.level}</td><td>${r.permissions.length}</td><td>${r.users}</td>
          <td class="acts">${r.editable && can('roles.manage') ? `<button class="btn out sm" data-re="${r.slug}">تعديل</button>${r.is_system ? '' : `<button class="btn out sm" data-rd="${r.slug}">حذف</button>`}` : '<small>ثابت</small>'}</td></tr>`).join('')}</table></div><div id="modal"></div>`;

      const roleOf = slug => d.roles.find(r => r.slug === slug);
      const userForm = u => {
        const roles = d.roles.filter(r => r.assignable || (u && u.role === r.slug)), cur = u ? u.role : (roles.find(r => r.slug === 'coordinator') || roles[roles.length - 1] || {}).slug;
        const { form } = dialog(u ? 'تعديل مستخدم' : 'مستخدم جديد (مشرف أو منسق أو غيره)', `<div class="grid4">${field('name', 'الاسم', u && u.name)}${field('phone', 'الجوال', u && u.phone, 'tel', 'dir="ltr" placeholder="05xxxxxxxx"')}${field('email', 'البريد', u && u.email, 'email', 'dir="ltr"')}
          <label class="f">الدور<select name="role">${roles.map(r => opt(r.slug, r.name, cur)).join('')}</select></label></div>
          <label><input type="checkbox" name="active" ${!u || u.is_active ? 'checked' : ''}> الحساب مفعّل</label>
          <details ${u ? 'open' : ''}><summary>تخصيص الصلاحيات لهذا المستخدم</summary><div data-perms></div></details>`, async f => {
          const role = roleOf(f.role.value), on = checked(f, 'perm'), body = { name: f.name.value, phone: f.phone.value.trim(), email: f.email.value.trim(), role: f.role.value, is_active: f.active.checked ? 1 : 0 };
          if (role.slug !== 'admin') Object.assign(body, { grants: on.filter(p => !role.permissions.includes(p)), denies: role.permissions.filter(p => !on.includes(p)) });
          const r = await api(u ? '/api/admin/admins/' + u.id : '/api/admin/admins', u ? 'PUT' : 'POST', body); draw(r);
        });
        const grid = on => { form.querySelector('[data-perms]').innerHTML = permGrid(d.catalog, on, form.role.value === 'admin' ? [] : d.myPermissions, 'perm', d.isSystem); };
        grid(u ? u.permissions : (roleOf(cur) || {}).permissions || []);
        form.role.onchange = () => grid((roleOf(form.role.value) || {}).permissions || []);
      };
      const roleForm = r => dialog(r ? 'تعديل دور' : 'دور جديد', `<div class="grid4">${field('name', 'اسم الدور', r && r.name, 'text', r && r.is_system ? 'readonly' : '')}${field('level', `المستوى (1 - ${Math.min(d.myLevel, 80) - 1})`, r ? r.level : 20, 'number', r && r.is_system ? 'readonly' : '')}${field('description', 'وصف مختصر', r && r.description)}</div>
        ${permGrid(d.catalog, r ? r.permissions : [], d.myPermissions, 'perm', d.isSystem)}`, async f => {
        const body = { name: f.name.value, level: f.level.value, description: f.description.value, permissions: checked(f, 'perm') };
        draw(await api(r ? '/api/admin/roles/' + r.slug : '/api/admin/roles', r ? 'PUT' : 'POST', body));
      });

      if (el('uadd')) el('uadd').onclick = () => userForm(null);
      if (el('radd')) el('radd').onclick = () => roleForm(null);
      $$('[data-ue]', P).forEach(b => b.onclick = () => userForm(d.admins.find(a => a.id === +b.dataset.ue)));
      $$('[data-ut]', P).forEach(b => b.onclick = async () => { const a = d.admins.find(x => x.id === +b.dataset.ut); const r = await act(() => api('/api/admin/admins/' + a.id, 'PUT', { is_active: a.is_active ? 0 : 1 }), 'تم'); if (r) draw(r); });
      $$('[data-ud]', P).forEach(b => b.onclick = async () => { if (!confirm('حذف هذا المستخدم؟')) return; const r = await act(() => api('/api/admin/admins/' + b.dataset.ud, 'DELETE'), 'تم الحذف'); if (r) draw(r); });
      $$('[data-re]', P).forEach(b => b.onclick = () => roleForm(roleOf(b.dataset.re)));
      $$('[data-rd]', P).forEach(b => b.onclick = async () => { if (!confirm('حذف هذا الدور؟')) return; const r = await act(() => api('/api/admin/roles/' + b.dataset.rd, 'DELETE'), 'تم الحذف'); if (r) draw(r); });
    };
    draw(await api('/api/admin/admins'));
  }

  // ---------------------------------------------------------------- vendors
  const VCLS = { approved: 'yes', pending_review: 'warn', pending_approval: 'warn', needs_info: 'warn', rejected: 'no', suspended: 'no', inactive: '', draft: '' };
  const MOVE = { approved: 'اعتماد وتفعيل', pending_approval: 'تمت المراجعة، إلى الاعتماد', needs_info: 'طلب استكمال البيانات', rejected: 'رفض', suspended: 'إيقاف مؤقت', inactive: 'تعطيل', pending_review: 'إعادة إلى المراجعة' };
  const VPERMS = { profile: 'تعديل الملف والمرفقات', offers: 'إدارة العروض والأسعار', card_models: 'إدارة نماذج البطاقات', orders: 'استقبال الطلبات وتنفيذها' };

  async function vendors(perms) {
    const can = p => perms.includes(p);
    const [list, cats] = await Promise.all([api('/api/admin/vendors'), api('/api/admin/vendor-categories')]);
    const services = can('catalog.view') ? await api('/api/admin/services') : cats.map(c => ({ id: null, name_ar: c.label }));
    const svcName = id => (services.find(s => s.id === id) || {}).name_ar || '#' + id;
    const P = el('pane'); let filter = '';
    const labels = Object.fromEntries(list.map(v => [v.status, v.statusLabel])), count = s => list.filter(v => v.status === s).length;
    P.innerHTML = `<div class="panel"><div class="cm-head"><div><h3>الموردون</h3><p class="hint">من يسجّل من <a href="/vendor" target="_blank">/vendor</a> يبدأ «مسودة»، ثم يرسل طلبه للمراجعة. لا يمارس أي نشاط تجاري قبل الاعتماد.</p></div>${can('vendors.manage') ? '<button class="btn dark sm" id="vadd">+ إضافة مورد</button>' : ''}</div>
      <div class="bar"><select id="vf"><option value="">كل الحالات (${list.length})</option>${Object.keys(labels).map(s => opt(s, `${labels[s]} (${count(s)})`)).join('')}</select></div><div id="vlist"></div></div><div id="modal"></div>`;
    const redraw = () => vendors(perms);
    const table = () => {
      el('vlist').innerHTML = `<table class="tbl"><tr><th>الاسم</th><th>التصنيف</th><th>المدينة</th><th>الحالة</th><th>المستندات</th><th>أُرسل</th><th></th></tr>${list.filter(v => !filter || v.status === filter).map(v => `<tr>
        <td data-notr>${esc(v.name)}<br><small dir="ltr">${esc(v.phone || v.email || '')}</small></td><td>${esc(v.category_label)}</td><td>${esc(v.city)}</td>
        <td><span class="badge ${VCLS[v.status]}">${esc(v.statusLabel)}</span>${v.status_note ? `<br><small>${esc(v.status_note)}</small>` : ''}</td><td>${v.documents}</td><td>${dt(v.submitted_at)}</td>
        <td class="acts"><button class="btn ${['pending_review', 'pending_approval'].includes(v.status) ? 'dark' : 'out'} sm" data-vr="${v.id}">${can('vendors.approve') ? 'مراجعة وقرار' : 'التفاصيل'}</button><a class="btn out sm" href="/vendors/${v.id}" target="_blank">معاينة</a>
        ${can('vendors.manage') ? `<button class="btn out sm" data-ve="${v.id}">تعديل</button><button class="btn out sm" data-vd="${v.id}">حذف</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7">لا يوجد موردون</td></tr>'}</table>`;
    };

    const review = async v => {
      const docs = await api(`/api/admin/vendors/${v.id}/documents`);
      const { form, close } = dialog(v.name, `<p><span class="badge ${VCLS[v.status]}">${esc(v.statusLabel)}</span> · ${esc(v.category_label)} · ${esc(v.city || '—')} · <span dir="ltr">${esc(v.phone || '')} ${esc(v.email || '')}</span></p>
        <p data-notr>${esc(v.about || '')}</p><p><b>نطاق العمل:</b> ${esc(v.service_area || '—')}</p><p><b>الخدمات المطلوبة:</b> ${v.requested_services.map(i => `<span class="tag">${esc(svcName(i))}</span>`).join(' ') || '—'}</p>
        <h4>المستندات</h4>${docs.map(x => `<p><a href="/vdoc/${x.id}" target="_blank" rel="noopener" data-notr>${esc(x.name)}</a> <small>${(x.size / 1024).toFixed(0)} KB · ${dt(x.created_at)}</small></p>`).join('') || '<p>لا مستندات.</p>'}
        ${can('vendors.approve') ? `<label class="f">ملاحظة للمورد (إلزامية عند الرفض أو طلب الاستكمال أو الإيقاف)<textarea name="note" rows="2"></textarea></label><div class="bar">${v.moves.map(m => `<button type="button" class="btn ${m === 'approved' ? 'dark' : 'out'} sm" data-to="${m}">${MOVE[m] || m}</button>`).join(' ')}</div>` : ''}`);
      $$('[data-to]', form).forEach(b => b.onclick = async () => {
        try { await api(`/api/admin/vendors/${v.id}/status`, 'POST', { status: b.dataset.to, note: form.note.value }); close(); toast('تم'); redraw(); }
        catch (x) { form.querySelector('[data-err]').textContent = x.message; }
      });
    };

    const edit = async v => {
      const isNew = !v; v = v || {};
      const chosen = v.allowed_services || v.requested_services || [], picks = services.filter(s => s.id);
      const { form } = dialog(isNew ? 'إضافة مورد' : 'تعديل مورد', `<div class="grid4">${field('name', 'اسم المورد', v.name)}<label class="f">التصنيف<select name="category">${cats.map(c => opt(c.slug, c.label, v.category)).join('')}</select></label>
        ${field('phone', 'جوال واتساب', v.phone, 'tel', 'dir="ltr"')}${field('email', 'البريد الإلكتروني', v.email, 'email', 'dir="ltr"')}${field('city', 'المدينة', v.city)}${field('service_area', 'نطاق العمل (المدن أو المناطق)', v.service_area)}
        ${field('discount_text', 'نص الخصم لعملاء المنصة', v.discount_text)}${field('commission_rate', 'عمولتك (مثال 10%)', v.commission_rate)}${field('sort_order', 'الترتيب', v.sort_order || 0, 'number')}${field('password', 'كلمة مرور (اختياري)', '', 'text', 'autocomplete="off"')}</div>
        ${isNew && can('vendors.approve') ? `<label class="f">الحالة<select name="status">${opt('approved', 'معتمد ونشط', 'approved')}${opt('pending_approval', 'بانتظار الاعتماد')}</select></label>` : ''}
        ${picks.length ? `<h4>الخدمات المعتمدة له <small>(بلا اختيار = دون تقييد)</small></h4><div class="permgrid"><fieldset>${picks.map(s => `<label><input type="checkbox" name="svc" value="${s.id}" ${chosen.includes(s.id) ? 'checked' : ''}> <span>${esc(s.name_ar)}</span></label>`).join('')}</fieldset></div>` : ''}
        <h4>صلاحياته في بوابة الشركاء</h4><div class="permgrid"><fieldset>${Object.entries(VPERMS).map(([k, l]) => `<label><input type="checkbox" name="vperm" value="${k}" ${!v.perms || v.perms.includes(k) ? 'checked' : ''}> <span>${l}</span></label>`).join('')}</fieldset></div>
        ${isNew ? '' : '<div data-media></div>'}`, async f => {
        const body = Object.fromEntries(['name', 'category', 'phone', 'email', 'city', 'service_area', 'discount_text', 'commission_rate', 'sort_order', 'password'].map(k => [k, f[k].value]));
        if (f.status) body.status = f.status.value;
        if (picks.length) body.services = checked(f, 'svc').map(Number);
        body.perms = checked(f, 'vperm');
        await api(isNew ? '/api/admin/vendors' : '/api/admin/vendors/' + v.id, isNew ? 'POST' : 'PUT', body); redraw();
      });
      const box = form.querySelector('[data-media]'); if (!box) return;
      box.innerHTML = '<h4>المرفقات المرفوعة</h4><button type="button" class="btn out sm">فتح وسائط المورد</button>';
      box.querySelector('button').onclick = () => MediaDialog({ base: '/api/admin', admin: true, entity: 'vendor', id: v.id, title: v.name });
    };

    el('vf').onchange = e => { filter = e.target.value; table(); };
    if (el('vadd')) el('vadd').onclick = () => edit(null);
    el('vlist').onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      const find = id => list.find(v => v.id === +id);
      if (b.dataset.vr) review(find(b.dataset.vr));
      else if (b.dataset.ve) edit(find(b.dataset.ve));
      else if (b.dataset.vd && confirm('حذف المورد؟')) { if (await act(() => api('/api/admin/vendors/' + b.dataset.vd, 'DELETE'), 'تم الحذف') !== undefined) redraw(); }
    };
    table();
  }

  // ---------------------------------------------------------------- audit log
  const ACTION = { 'user.create': 'إضافة مستخدم', 'user.update': 'تعديل مستخدم', 'user.delete': 'حذف مستخدم', 'role.create': 'إضافة دور', 'role.update': 'تعديل دور', 'role.delete': 'حذف دور', 'case.coordinator': 'إسناد منسق', 'vendor.create': 'إضافة مورد', 'vendor.status': 'قرار على مورد', 'vendor.submit': 'طلب تسجيل مورد' };
  const METHOD = { POST: 'إضافة / إجراء', PUT: 'تعديل', PATCH: 'تعديل', DELETE: 'حذف' };
  const actionLabel = a => { if (ACTION[a]) return ACTION[a]; const m = /^(denied )?(GET|POST|PUT|PATCH|DELETE) /.exec(a); return m ? (m[1] ? 'محاولة مرفوضة' : METHOD[m[2]] || m[2]) : a; };
  async function auditView() {
    const P = el('pane');
    P.innerHTML = `<div class="panel"><h3>السجل الرقابي</h3><p class="hint">كل إضافة أو تعديل أو اعتماد أو تغيير صلاحيات، ومن نفّذه ومتى. لا يمكن تعديل السجل أو حذفه.</p><div class="bar"><input id="aq" placeholder="بحث باسم المنفّذ أو العملية"></div><div id="alist"></div></div>`;
    const load = async q => {
      const rows = await api('/api/admin/audit?q=' + encodeURIComponent(q || ''));
      el('alist').innerHTML = `<table class="tbl"><tr><th>التاريخ</th><th>المنفّذ</th><th>العملية</th><th>العنصر</th><th>التفاصيل</th></tr>${rows.map(r => `<tr><td>${dt(r.created_at)}</td><td data-notr>${esc(r.actor_name || r.actor)}<br><small dir="ltr">${esc(r.ip || '')}</small></td>
        <td>${esc(actionLabel(r.action))}<br><small dir="ltr">${esc(r.action)}</small></td><td><small dir="ltr">${esc(r.entity)} ${r.entity_id ?? ''}</small></td>
        <td>${r.detail ? `<details><summary>عرض</summary><pre dir="ltr" data-notr style="white-space:pre-wrap;max-width:420px">${esc(r.detail)}</pre></details>` : '—'}</td></tr>`).join('') || '<tr><td colspan="5">لا سجلات مطابقة.</td></tr>'}</table>`;
    };
    let tm; el('aq').oninput = e => { clearTimeout(tm); tm = setTimeout(() => load(e.target.value), 300); };
    await load('');
  }

  // ---------------------------------------------------------------- my notifications (button in the panel header)
  async function bell(button, box) {
    let rows = []; try { rows = await api('/api/staff/notifications'); } catch { return; }
    const unread = rows.filter(n => !n.read_at).length;
    button.innerHTML = `<span>الإشعارات</span>${unread ? ` <span class="badge no">${unread}</span>` : ''}`;
    button.onclick = async () => {
      if (box.innerHTML) { box.innerHTML = ''; return; }
      box.innerHTML = `<div class="panel"><h3>الإشعارات</h3>${rows.map(n => `<p>${n.read_at ? '' : '<span class="badge warn">جديد</span> '}${esc(n.text)} <small>${dt(n.created_at)}</small></p>`).join('') || '<p>لا إشعارات.</p>'}</div>`;
      if (unread) { await api('/api/staff/notifications/read', 'POST', {}).catch(() => {}); rows = rows.map(n => ({ ...n, read_at: n.read_at || new Date().toISOString() })); button.innerHTML = '<span>الإشعارات</span>'; }
    };
  }

  window.Access = { users, vendors, audit: auditView, bell };
})();
