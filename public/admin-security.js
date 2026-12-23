// Admin tab «الأمان والمصادقة الثنائية»: every staff member sets up and proves their own second factor (an authenticator app);
// the system administrator also sees who is enrolled, turns enforcement on or off and resets an account.
// Uses the helpers from admin.js (act, dt, esc, api) at call time.
(() => {
  window.AdminSecurity = async pane => {
    const root = document.createElement('div'); pane.replaceChildren(root);
    let st = await api('/api/admin/mfa/status'), users = null, enroll = null, codes = null;
    try { users = await api('/api/admin/mfa/users'); } catch { users = null; }              // only the system administrator may
    const q = s => root.querySelector(s), reload = async () => { st = await api('/api/admin/mfa/status'); try { users = await api('/api/admin/mfa/users'); } catch { users = null; } draw(); };
    function draw() {
      root.innerHTML = `<div class="panel"><h3>المصادقة الثنائية</h3>
<p class="hint">رمز من تطبيق مصادقة على جوالك (مثل Google Authenticator أو Microsoft Authenticator) يُطلب قبل العمليات المالية والإدارية الحساسة: التسويات والاسترجاع والفواتير والعمولات والصلاحيات والشروط. ${st.enforce ? '<b>الإلزام مفعّل الآن.</b>' : 'الإلزام غير مفعّل بعد.'}</p>
<p>حالتك: <b>${st.enrolled ? 'مفعّلة' : st.pending ? 'بدأت التفعيل ولم تكمله' : 'غير مفعّلة'}</b>${st.verifiedUntil ? ` · أثبتّ هويتك حتى ${dt(st.verifiedUntil)}` : ''}${st.enrolled ? ` · رموز الاسترداد المتبقية: ${st.recoveryLeft}` : ''}</p>
${codes ? `<div class="panel"><b>رموز الاسترداد — احفظها الآن في مكان آمن؛ لن تظهر مرة أخرى. كل رمز يعمل مرة واحدة:</b><pre dir="ltr">${codes.map(esc).join('\n')}</pre></div>` : ''}
${!st.enrolled ? (enroll ? `<div class="panel"><p>1) أضف الحساب في تطبيق المصادقة بإدخال هذا المفتاح يدوياً (نوع: قائم على الوقت):</p><p dir="ltr"><b>${esc(enroll.secret)}</b></p><p class="hint" dir="ltr">${esc(enroll.uri)}</p>
<div class="row"><label class="f">2) اكتب الرمز الظاهر في التطبيق<input data-code inputmode="numeric" maxlength="6" dir="ltr"></label><button type="button" class="btn dark sm" data-confirm>تأكيد وتفعيل</button></div></div>` : '<div class="row"><button type="button" class="btn dark" data-enroll>بدء التفعيل</button></div>')
  : `<div class="row"><label class="f">إثبات الهوية الآن (رمز التطبيق أو رمز استرداد)<input data-proof dir="ltr"></label><button type="button" class="btn dark sm" data-verify>تحقق</button> <button type="button" class="btn out sm" data-disable>إلغاء التفعيل</button></div>`}</div>
${users ? `<div class="panel"><h4>مدير النظام: الإلزام والحسابات</h4>
<div class="row"><b>الإلزام: ${users.config.enforce ? 'مفعّل' : 'غير مفعّل'}</b> <button type="button" class="btn ${users.config.enforce ? 'out' : 'dark'} sm" data-enforce="${users.config.enforce ? 0 : 1}">${users.config.enforce ? 'إيقاف الإلزام' : 'تفعيل الإلزام'}</button> <small>لا يمكن التفعيل قبل أن تُفعّل حسابك أنت وتثبت هويتك. بعد التفعيل، من لم يفعّل حسابه لن ينفّذ العمليات الحساسة.</small></div>
<table class="tbl"><tr><th>الحساب</th><th>الدور</th><th>الحالة</th><th></th></tr>${users.users.map(u => `<tr><td>${esc(u.name || u.phone || u.email)}</td><td>${esc(u.role)}</td><td>${u.enrolled ? 'مفعّلة منذ ' + dt(u.since) : 'غير مفعّلة'}${u.locked ? ' <span class="badge no">مقفلة مؤقتاً</span>' : ''}</td><td>${u.enrolled ? `<button type="button" class="btn out sm" data-reset="${u.id}">إعادة ضبط</button>` : ''}</td></tr>`).join('')}</table></div>` : ''}`;
    }
    root.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      const run = (fn, ok, after) => act(fn, ok).then(async good => { if (good) { if (after) after(good); await reload(); } return good; });
      if (b.dataset.enroll !== undefined) { try { enroll = await api('/api/admin/mfa/enroll', 'POST', {}); st.pending = true; draw(); } catch (x) { alert(x.message); } }
      else if (b.dataset.confirm !== undefined) { try { const r = await api('/api/admin/mfa/confirm', 'POST', { code: q('[data-code]').value }); codes = r.recoveryCodes; enroll = null; await reload(); } catch (x) { alert(x.message); } }
      else if (b.dataset.verify !== undefined) { const v = q('[data-proof]').value.trim(); await run(() => api('/api/admin/mfa/verify', 'POST', /^\d{6}$/.test(v) ? { code: v } : { recovery: v }), 'تم التحقق'); }
      else if (b.dataset.disable !== undefined) { if (confirm('إلغاء المصادقة الثنائية لحسابك؟')) { try { await api('/api/admin/mfa/disable', 'POST', {}); codes = null; await reload(); } catch (x) { alert(x.message); } } }
      else if (b.dataset.enforce !== undefined) await run(() => api('/api/admin/mfa/config', 'PUT', { enforce: b.dataset.enforce === '1' }), 'تم الحفظ');
      else if (b.dataset.reset) { if (confirm('إعادة ضبط المصادقة الثنائية لهذا الحساب؟ سيحتاج إلى تفعيلها من جديد.')) await run(() => api(`/api/admin/mfa/reset/${b.dataset.reset}`, 'POST', {}), 'أُعيد الضبط'); }
    });
    draw();
  };
})();
