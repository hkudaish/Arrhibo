const st = { plan: 'qr_whatsapp', inv: 150 }, P = D.pricing;
function calc() {
  const free = st.plan === 'free', n = free ? Math.min(st.inv, P.freeMax) : Math.max(st.inv, P.minInvites);
  const L = [];
  if (st.plan === 'system') L.push(['بوابة الدخول والماسح', n * P.qrOnlyPrice]);
  else if (!free) { L.push(['إرسال واتساب', n * P.basePricePerInvite], ['تأكيد الحضور', n * P.rsvpPricePerInvite]); if (st.plan === 'qr_whatsapp') L.push(['الباركود والماسح', n * P.qrPricePerInvite]); }
  const t = L.reduce((a, l) => a + l[1], 0);
  $('#lines').innerHTML = `<div class="ln"><span>الباقة</span><b>${$('#plans .on b').textContent}</b></div><div class="ln"><span>الدعوات</span><b>${n}</b></div>` + L.map(l => `<div class="ln"><span>${l[0]}</span><b>${fmt(l[1])} ر.س</b></div>`).join('');
  $('#total').textContent = fmt(t);
  $('#go').href = `/checkout?plan=${st.plan}&invites=${n}&comp=${$('#comp').value || 0}`;
}
$('#plans').onclick = e => { const b = e.target.closest('button'); if (!b) return; document.querySelectorAll('#plans button').forEach(x => x.classList.toggle('on', x === b)); st.plan = b.dataset.plan; calc(); };
$('#inv').oninput = e => { st.inv = +e.target.value || 0; $('#invr').value = st.inv; calc(); };
$('#invr').oninput = e => { st.inv = +e.target.value; $('#inv').value = st.inv; calc(); };
$('#comp').oninput = calc; calc();
