'use strict';
(async () => {
  const response = await fetch('/api/demo/status'); if (!response.ok) return;
  const state = await response.json();
  const bar = document.createElement('aside'); bar.className = 'demo-bar noprint'; bar.setAttribute('aria-label', 'وضع المحاكاة');
  bar.innerHTML = `<strong>${state.active ? 'محاكاة — بيانات تجريبية معزولة' : 'اختبار رحلة المستخدم'}</strong><label>الدور <select aria-label="دور المحاكاة"><option value="customer">العميل</option><option value="vendor">المورد</option><option value="admin">مدير النظام (محاكاة)</option></select></label><label><input type="checkbox"> تجاوز الدفع الإلكتروني</label><button type="button" class="btn gold sm" data-demo-switch>${state.active ? 'تبديل الدور / تطبيق' : 'بدء المحاكاة'}</button>${state.active ? '<button type="button" class="btn sm" data-demo-exit>العودة للإدارة الفعلية</button>' : ''}<button type="button" class="btn sm" data-demo-reset>حذف البيانات التجريبية</button><small>لا مدفوعات أو رسائل فعلية. البيئة التجريبية مشتركة بين مديري النظام.</small><span role="status"></span>`;
  bar.querySelector('select').value = state.active ? state.role : 'customer'; bar.querySelector('input').checked = state.bypass;
  document.body.prepend(bar);
  if (!state.available) { bar.querySelector('[data-demo-switch]').disabled = true; bar.querySelector('[role=status]').textContent = 'بيئة المحاكاة المستقلة غير متصلة'; }
  async function action(route, data) {
    const status = bar.querySelector('[role=status]'); status.textContent = 'جارٍ التنفيذ…';
    try { const r = await window.api('/api/demo/' + route, 'POST', data); if (r.error) throw new Error(r.error); if (route === 'reset') { for (const k of ['il_cart','il_ct','il_cust','tpl']) localStorage.removeItem('arrhibo_demo:'+k); status.textContent = 'حُذفت البيانات التجريبية. انتظر إعادة تشغيل بيئة المحاكاة ثم حدّث الصفحة.'; } else location.href = r.redirect; }
    catch (e) { status.textContent = e.message || 'تعذّر تنفيذ الإجراء'; }
  }
  bar.querySelector('[data-demo-switch]').onclick = () => action('switch', { role: bar.querySelector('select').value, bypass: bar.querySelector('input').checked });
  bar.querySelector('[data-demo-exit]')?.addEventListener('click', () => action('exit', {}));
  bar.querySelector('[data-demo-reset]').onclick = () => { if (confirm('حذف جميع الطلبات والمعاملات والحسابات التجريبية في بيئة المحاكاة المشتركة؟ لا يشمل ذلك البيانات الفعلية.')) action('reset', { confirm: 'DELETE_DEMO_ONLY' }); };
})();
