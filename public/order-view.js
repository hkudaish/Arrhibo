// Customer-facing order tracking, shared by the dashboard («طلباتي») and the public tracking page (/track).
// Shows: where the order is, who must act next (highlighting the customer's own actions), items per supplier, money, and a timeline.
window.orderView = {
  KIND: { invitation: 'دعوات إلكترونية', service: 'خدمات', package: 'باقة خدمات', inquiry: 'استفسار' },
  bar: p => `<div class="prog" title="${p}%"><i style="width:${p}%"></i></div>`,
  when: v => v ? new Date(v).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }) : '',
  // one order, full detail. `mine` = signed-in owner (actions enabled); false = read-only tracking by reference + phone
  detail(d, mine) {
    const m = d.money, can = d.can || {}, steps = ['بدء', 'المتطلبات', 'التسعير', 'تأكيدك', 'الدفع', 'التأكيد', 'التنفيذ', 'التقييم', 'الإغلاق'];
    return `<div class="panel ov"><h3>${esc(d.ref)} <span class="badge ${['CLOSED', 'REFUNDED'].includes(d.stage) ? 'yes' : ['CANCELLED', 'DISPUTED', 'PAYMENT_FAILED'].includes(d.stage) ? 'no' : 'warn'}">${esc(d.stageLabel)}</span></h3>
      ${this.bar(d.progress)}<p><small>${this.KIND[d.kind] || ''} · ${this.when(d.createdAt)}</small></p>
      ${d.nextAction ? `<div class="nextbox ${d.nextBy === 'customer' ? 'late' : ''}"><b>${d.nextBy === 'customer' ? 'مطلوب منك: ' : 'الخطوة التالية: '}</b>${esc(d.nextAction)}</div>` : ''}
      ${mine && !['INITIATED', 'REQUIREMENTS', 'FEASIBILITY', 'QUOTED'].includes(d.stage) ? `<p><a class="btn out sm" href="/api/my/cases/${d.id}/contract/print" target="_blank" rel="noopener">عقد الطلب</a>${(d.invoices || []).map(x => ` <a class="btn out sm" href="/api/my/invoices/${x.id}/print" target="_blank" rel="noopener">${esc(x.kind)} ${esc(x.number)}</a>`).join('')}</p>` : ''}
      ${mine && (d.canChange || (d.changes || []).length) ? `<div class="panel"><h4>طلبات التغيير</h4>${(d.changes || []).map(x => `<p><b>${esc(x.kind)}</b> — ${esc(x.description)} — ${esc(x.statusLabel)}${x.quoteNote ? `<br><small>رد المنصة: ${esc(x.quoteNote)}${x.amount != null ? ' — السعر ' + fmt(x.amount) + ' ر.س' : ''}</small>` : ''}${x.status === 'quoted' ? `<br><button class="btn dark sm" data-a="chyes" data-c="${x.id}">أوافق</button> <button class="btn out sm" data-a="chno" data-c="${x.id}">لا أوافق</button>` : ''}${x.live ? ` <button class="btn out sm" data-a="chwd" data-c="${x.id}">سحب الطلب</button>` : ''}</p>`).join('')}${d.canChange ? `<button class="btn out sm" data-a="change" data-items='${esc(JSON.stringify(d.items.filter(i => !['CANCELLED', 'ACCEPTED'].includes(i.stage)).map(i => ({ id: i.id, title: i.title }))))}'>طلب تغيير</button>` : ''}</div>` : ''}
      ${(d.disputes || []).length ? `<div class="panel"><h4>الشكاوى والنزاعات</h4>${d.disputes.map(x => `<p><b>${esc(x.category)}</b> — ${esc(x.status)}${x.outcome ? ` — ${esc(x.outcome)}: ${esc(x.outcomeNote || '')}` : ''}</p>`).join('')}</div>` : ''}
      ${mine ? `<div class="bar">${can.confirm ? '<button class="btn dark sm" data-a="confirm">تأكيد عرض السعر</button>' : ''}${can.pay ? `<button class="btn gold sm" data-a="pay" data-order="${d.orderId}">إتمام الدفع</button>` : ''}${can.cancel ? '<button class="btn out sm" data-a="cancel">إلغاء الطلب</button>' : ''}${can.dispute ? '<button class="btn out sm" data-a="dispute">لدي مشكلة في الطلب</button>' : ''}</div>` : ''}
      ${can.rate ? `<div class="panel"><h4>كيف كانت تجربتك؟</h4><div class="row">${[1, 2, 3, 4, 5].map(n => `<button class="btn out sm" data-a="rate" data-n="${n}">${'★'.repeat(n)}</button>`).join(' ')}</div></div>` : ''}
      <h4>الخدمات</h4><table><tr><th>الخدمة</th><th>الجهة المنفّذة</th><th>الحالة</th><th>الموعد</th><th></th></tr>${d.items.map(i => `<tr><td>${esc(i.title)}<br><small>${fmt(i.amount)} ر.س</small></td><td><small>${esc(i.provider || 'المنصة')}</small>${i.collectedBy === 'vendor' ? '<br><small>تدفع قيمتها للمورّد مباشرة</small>' : ''}${mine && i.provider && !['PENDING', 'CANCELLED'].includes(i.stage) ? `<br><button class="btn out sm" data-a="msgs" data-i="${i.id}">مراسلة المورّد</button>` : ''}</td><td><span class="badge ${i.stage === 'ACCEPTED' ? 'yes' : i.stage === 'CANCELLED' || i.stage === 'SUPPLIER_UNAVAILABLE' ? 'no' : ''}">${esc(i.stageLabel)}</span></td><td><small>${i.scheduledFor || '—'}</small></td>
        <td>${mine && ['DELIVERED', 'QA_PASSED'].includes(i.stage) ? `<button class="btn dark sm" data-a="accept" data-i="${i.id}">قبول</button> <button class="btn out sm" data-a="revision" data-i="${i.id}">طلب تعديل</button>` : mine && i.stage === 'IN_REVIEW' && i.kind !== 'design' ? `<button class="btn dark sm" data-a="accept" data-i="${i.id}">اعتماد</button> <button class="btn out sm" data-a="revision" data-i="${i.id}">طلب تعديل</button>` : ''}</td></tr>`).join('')}</table>
      <h4>المبالغ</h4><div class="stats"><div class="stat"><b>${fmt(m.total)}</b>إجمالي الطلب</div><div class="stat"><b>${fmt(m.paid)}</b>مدفوع</div>${m.balanceDue ? `<div class="stat"><b>${fmt(m.balanceDue)}</b>المتبقي</div>` : ''}${m.refunded ? `<div class="stat"><b>${fmt(m.refunded)}</b>مسترجع</div>` : ''}${m.refundDue ? `<div class="stat"><b>${fmt(m.refundDue)}</b>سيُسترجع لك</div>` : ''}</div>
      ${d.invitation ? `<p><small>ضيوف: ${d.invitation.guests} · وصلتهم الدعوة: ${d.invitation.delivered} · قبلوا: ${d.invitation.accepted} · حضروا: ${d.invitation.attended}</small></p>` : ''}
      <h4>سجل الطلب</h4><ol class="tl">${d.log.map(l => `<li><b>${esc(l.text)}</b> <small>${this.when(l.created_at)}</small></li>`).join('')}</ol>
      ${mine ? '<div class="bar"><input id="omsg" placeholder="رسالة لفريق الخدمة بخصوص هذا الطلب" style="flex:1"><button class="btn out sm" id="osend">إرسال</button></div>' : ''}</div>`;
  },
  // wires the buttons of detail(); `reload` re-renders after a change
  bind(root, id, reload, toast) {
    const call = async (path, body, ok) => { try { await api(`/api/my/cases/${id}/${path}`, 'POST', body || {}); if (ok) toast(ok); reload(); } catch (x) { toast(x.message, true); } };
    root.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
      const a = b.dataset.a;
      if (a === 'confirm') return call('confirm', {}, 'تم تأكيد الطلب');
      if (a === 'pay') return location = '/checkout?pay=' + b.dataset.order;
      if (a === 'cancel') { const reason = prompt('سبب الإلغاء'); if (reason) call('cancel', { reason }, 'تم إلغاء الطلب'); return; }
      if (a === 'dispute') { const reason = prompt('اشرح المشكلة'); if (reason) call('dispute', { description: reason, category: 'other' }, 'تم فتح نزاع وسيتواصل معك فريقنا خلال ساعة'); return; }
      if (a === 'rate') { const note = prompt('ملاحظة (اختياري)') || ''; return call('rate', { rating: +b.dataset.n, note }, 'شكراً لتقييمك'); }
      if (a === 'chyes' || a === 'chno') { try { await api(`/api/my/changes/${b.dataset.c}/decide`, 'POST', { accept: a === 'chyes' }); toast(a === 'chyes' ? 'نُفِّذ التغيير' : 'تم رفض التغيير'); reload(); } catch (x) { toast(x.message, true); } return; }
      if (a === 'chwd') { try { await api(`/api/my/changes/${b.dataset.c}/withdraw`, 'POST', {}); toast('سُحب الطلب'); reload(); } catch (x) { toast(x.message, true); } return; }
      if (a === 'change') {
        const items = JSON.parse(b.dataset.items || '[]'), k = prompt('نوع التغيير:\n1 تغيير موعد خدمة\n2 تعديل خدمة\n3 إضافة خدمة\n4 إلغاء خدمة'); const kind = { 1: 'reschedule', 2: 'modify', 3: 'add_service', 4: 'remove_service' }[(k || '').trim()]; if (!kind) return;
        const body = { kind }; if (kind !== 'add_service') { const n = parseInt(prompt('رقم الخدمة:\n' + items.map((i, n) => `${n + 1} ${i.title}`).join('\n')), 10); if (!items[n - 1]) return; body.itemId = items[n - 1].id; }
        if (kind === 'reschedule') { body.date = prompt('الموعد الجديد (YYYY-MM-DD)'); if (!body.date) return; } if (kind === 'add_service') { body.title = prompt('ما الخدمة التي تريد إضافتها؟'); if (!body.title) return; }
        body.description = prompt('تفاصيل الطلب') || ''; try { await api(`/api/my/cases/${id}/changes`, 'POST', body); toast('أُرسل طلبك وسنردّ عليك'); reload(); } catch (x) { toast(x.message, true); } return;
      }
      if (a === 'msgs') {
        const item = b.dataset.i, mask = document.createElement('div'); mask.className = 'mask'; document.body.append(mask);
        const draw = async note => { let t; try { t = await api(`/api/my/items/${item}/messages`); } catch (x) { mask.remove(); return toast(x.message, true); }
          mask.innerHTML = `<div class="dlg"><div class="dh"><h3>مراسلة المورّد — ${esc(t.title)}</h3><button class="btn out sm" data-x>إغلاق</button></div><div class="db"><p class="hint">تتم المراسلة عبر المنصة، وتُخفى أرقام التواصل والروابط والحسابات حمايةً لك ولحقوقك في الطلب.</p>${t.messages.map(m => `<p><b>${m.side === 'customer' ? 'أنت' : m.side === 'vendor' ? 'المورّد' : 'فريق المنصة'}:</b> ${esc(m.body)}</p>`).join('') || '<p class="hint">لا رسائل بعد.</p>'}${note ? `<p class="hint">${esc(note)}</p>` : ''}<div class="row"><input data-t maxlength="2000" style="flex:1"><button class="btn dark sm" data-send>إرسال</button></div></div></div>`;
          mask.querySelector('[data-x]').onclick = () => mask.remove();
          mask.querySelector('[data-send]').onclick = async () => { const body = mask.querySelector('[data-t]').value; if (!body.trim()) return; try { const r = await api(`/api/my/items/${item}/messages`, 'POST', { body }); await draw(r.masked ? 'أُخفيت وسيلة تواصل من رسالتك؛ التواصل يتم داخل المنصة.' : ''); } catch (x) { toast(x.message, true); } }; };
        return draw('');
      }
      if (a === 'accept') return call(`items/${b.dataset.i}/accept`, {}, 'تم القبول');
      if (a === 'revision') { const reason = prompt('ما التعديل المطلوب؟'); if (reason) call(`items/${b.dataset.i}/revision`, { reason }, 'أُرسل طلب التعديل'); }
    });
    const s = root.querySelector('#osend'); if (s) s.onclick = () => { const text = root.querySelector('#omsg').value; if (text.trim()) call('message', { text }, 'أُرسلت رسالتك'); };
  },
};
