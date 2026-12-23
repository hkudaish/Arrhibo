// "Contact us" form.
(() => {
  const f = $('#cf'), msg = $('#cmsg');
  f.onsubmit = async e => {
    e.preventDefault();
    const b = f.querySelector('button[type=submit]'), data = Object.fromEntries(new FormData(f));
    msg.className = 'err'; msg.textContent = '';
    if (!data.name.trim() || !data.contact.trim() || !data.message.trim()) { msg.textContent = 'أكمل الاسم ووسيلة التواصل والرسالة'; return; }
    b.disabled = true;
    try {
      await api('/api/contact', 'POST', { ...data, lang: document.documentElement.lang });
      f.innerHTML = '<p class="ok"><b>وصلتنا رسالتك، شكراً لك. سنتواصل معك قريباً.</b></p><a class="btn dark" href="/">الرئيسية</a>';
    } catch (x) { msg.textContent = x.message; b.disabled = false; }
  };
})();
