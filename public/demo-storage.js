'use strict';
// Page-local namespace keeps real carts, contact details and selected designs out of demos.
(() => {
  const demo = document.currentScript.dataset.demo === '1';
  const keys = new Set(['il_cart', 'il_ct', 'il_cust', 'tpl']);
  for (const name of ['getItem', 'setItem', 'removeItem']) {
    const original = Storage.prototype[name];
    Storage.prototype[name] = function (key, ...args) { return original.call(this, this === localStorage && demo && keys.has(key) ? 'arrhibo_demo:' + key : key, ...args); };
  }
  const original = window.fetch;
  if (demo) document.addEventListener('click', event => { const link=event.target.closest('a[href]'); if (link && /^(https?:\/\/(wa\.me|api\.whatsapp\.com)|whatsapp:|mailto:|tel:)/i.test(link.href)) { event.preventDefault(); alert('هذا رابط اتصال فعلي؛ الإرسال الخارجي معطل في وضع المحاكاة.'); } }, true);
  window.fetch = (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin === location.origin) { const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined)); headers.set('x-arrhibo-mode', demo ? '1' : '0'); options = { ...options, headers }; }
    return original(input, options);
  };
})();
