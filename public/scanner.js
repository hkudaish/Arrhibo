const G = D.gate, A = $('#app');
A.innerHTML = `<h2 id="t"></h2><div id="cnt" class="stat"></div><video id="v" playsinline muted></video><p id="cam" class="err"></p>
<div class="bar"><input id="code" placeholder="أو الصق رمز/رابط البطاقة"><input id="n" type="number" min="1" placeholder="عدد" style="max-width:80px"><button class="btn dark" id="chk">تحقق</button></div><div id="out"></div>`;
async function stats() { const s = await api('/api/gate/' + G); $('#t').textContent = s.title; $('#cnt').innerHTML = `داخل القاعة: <b>${s.inside}</b> من ${s.total}`; }
let busy = false;
async function scan(code) {
  if (busy) return; busy = true;
  try {
    const r = await api(`/api/gate/${G}/scan`, 'POST', { code, count: $('#n').value || undefined });
    $('#out').innerHTML = `<div class="res ${r.status === 'ok' ? 'ok' : r.status === 'duplicate' ? 'dup' : 'bad'}">${esc(r.message)}${r.name ? `<br>${esc(r.name)}` : ''}${r.entered ? `<br>دخل ${r.entered} · المتبقي ${r.remaining}` : ''}${r.at ? `<br>${esc(r.at)}` : ''}</div>`; stats();
    if (navigator.vibrate) navigator.vibrate(r.status === 'ok' ? 80 : [200, 100, 200]);
  } catch (x) { $('#out').textContent = x.message; }
  setTimeout(() => busy = false, 2000);
}
$('#chk').onclick = () => $('#code').value && scan($('#code').value);
stats().catch(() => { A.innerHTML = '<p class="err">رابط الماسح غير صالح أو المناسبة غير مفعّلة.</p>'; }); setInterval(() => stats().catch(() => {}), 15000);
(async () => {
  if (!('BarcodeDetector' in window)) return $('#cam') && ($('#cam').textContent = 'المتصفح لا يدعم المسح بالكاميرا، استخدم الإدخال اليدوي.');
  try {
    const v = $('#v'); v.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); await v.play();
    const det = new BarcodeDetector({ formats: ['qr_code'] });
    setInterval(async () => { const c = await det.detect(v).catch(() => []); if (c[0]) scan(c[0].rawValue); }, 500);
  } catch { $('#cam') && ($('#cam').textContent = 'تعذر تشغيل الكاميرا (يتطلب HTTPS وإذن الكاميرا).'); }
})();
