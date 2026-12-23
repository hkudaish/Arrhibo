// Public order tracking: reference number + the phone the order was made with (read-only).
(() => {
  const f = $('#tf'); if (!f) return;
  const q = new URLSearchParams(location.search); if (q.get('ref')) f.ref.value = q.get('ref');
  f.onsubmit = async e => {
    e.preventDefault(); $('#terr').textContent = '';
    try { const d = await api('/api/track', 'POST', { ref: f.ref.value, phone: f.phone.value }); $('#tres').innerHTML = orderView.detail({ ...d, can: {} }, false); }
    catch (x) { $('#tres').innerHTML = ''; $('#terr').textContent = x.message; }
  };
})();
