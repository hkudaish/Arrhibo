'use strict';
const BRAND = 'ارحبوا';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Brand lockup: one image per theme (CSS shows the matching one)
const LOGO = '<img class="logo logo-l" src="/logo-light.png" alt="' + BRAND + '" width="640" height="445"><img class="logo logo-d" src="/logo-dark.png" alt="" width="640" height="445" aria-hidden="true">';
const json = o => JSON.stringify(o).replace(/</g, '\\u003c');

// small scripts run before first paint; the Content-Security-Policy allows exactly these (security.js)
const BOOT = [
  String.raw`try{var q=/[?&]lang=(en|ar)/.exec(location.search);if(q)localStorage.setItem("lang",q[1]);if(localStorage.getItem("lang")==="en"){var h=document.documentElement;h.lang="en";h.dir="ltr";h.classList.add("i18n-wait");["/i18n-en.js","/i18n.js"].forEach(function(u){var s=document.createElement("script");s.src=u;s.async=false;document.head.appendChild(s)});setTimeout(function(){h.classList.remove("i18n-wait")},4000)}}catch(e){}`,
  String.raw`try{var p=location.pathname,o=localStorage.getItem("occ");if(p==="/"){localStorage.removeItem("occ");o=null}if(o&&/^(private|event)$/.test(o)&&!/^[/](admin|scan|g[/]|print|vendor([/]|$))/.test(p))document.documentElement.dataset.occasion=o}catch(e){}`,
  String.raw`try{var t=localStorage.getItem("theme")||(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light");document.documentElement.dataset.theme=t}catch(e){}`,
];

let FLAGS = {};
// Floating WhatsApp button (only when the platform phone is set in the admin settings): 05xxxxxxxx -> 966xxxxxxxxx
const waFloat = () => { const n = String(FLAGS.platformPhone || '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '966'); return n ? '<a class="wa-float" target="_blank" rel="noopener" aria-label="تواصل عبر واتساب" href="https://wa.me/' + n + '"><i class="fa-brands fa-whatsapp"></i></a>' : ''; };
function layout(title, body, { data, script, bare, user, desc } = {}) {
  const nav = bare ? '' : `<header class="nav"><a class="brand" href="/" aria-label="${BRAND} - الدعوات الرقمية الفاخرة">${LOGO}</a>
  <button type="button" class="menu-toggle" aria-controls="main-nav" aria-expanded="false" aria-label="القائمة الرئيسية"><i class="fa-solid fa-bars" aria-hidden="true"></i></button><nav id="main-nav" aria-label="التنقل الرئيسي"><a href="/">الرئيسية</a><a href="/designs">التصاميم</a><a href="/contact">اتصل بنا</a>${FLAGS.vendorsEnabled === false ? (FLAGS.seoEnabled === false ? '' : '<a href="/services">خدماتنا</a>') : '<a href="/vendors">دليل الخدمات</a>'}${FLAGS.seoEnabled === false ? '' : '<a href="/blog">الدليل الإرشادي</a>'}<a class="mobile-track" href="/track">تتبّع طلبك</a><div class="mobile-occasions occsw" role="group" aria-label="نوع المناسبة"><button type="button" data-occ="private">مناسبات خاصة</button><button type="button" data-occ="event">الفعاليات والمؤتمرات</button></div></nav>
  <div class="nav-cta"><div class="occsw" role="group" aria-label="نوع المناسبة"><button type="button" data-occ="private" title="مناسبات خاصة" aria-label="مناسبات خاصة"><i class="fa-solid fa-ring"></i></button><button type="button" data-occ="event" title="الفعاليات والمؤتمرات" aria-label="الفعاليات والمؤتمرات"><i class="fa-solid fa-people-group"></i></button></div>${FLAGS.vendorsEnabled === false ? '' : '<a class="cartl" href="/cart" aria-label="السلة"><i class="fa-solid fa-cart-shopping"></i><b data-cartn hidden>0</b></a>'}<button class="theme-btn" id="theme" type="button" aria-label="تبديل الوضع الليلي والنهاري"><i class="fa-solid fa-moon"></i></button><span class="authnav" id="authnav">${user ? '<a class="btn gold sm who" href="/dashboard" title="لوحة مناسبتي" data-notr>' + esc(user.name || 'حسابي') + '</a><button type="button" class="btn ghost sm" data-logout>تسجيل خروج</button>' : '<a class="btn ghost sm" href="/host/login" data-login>تسجيل الدخول</a>'}</span>${user ? '' : '<a class="btn gold sm" href="/checkout' + (FLAGS.freeEnabled === false ? '' : '?plan=free') + '">جهّز دعوتك</a>'}<button type="button" class="langsw" data-lang aria-label="English / العربية" data-notr>EN</button></div></header>`;
  const foot = bare ? '' : `<footer class="foot"><div><span class="foot-logo">${LOGO}</span><p>منصة متكاملة لحفلات الأفراح والمناسبات الرسمية والاجتماعية</p></div>
  <div><a href="/terms">الشروط</a> <a href="/privacy">الخصوصية</a> <a href="/refund">الاسترجاع</a> ${FLAGS.vendorsEnabled === false ? '' : '<a href="/vendor-terms">شروط الموردين</a> '}<a href="/track">تتبّع طلبك</a> <a href="/contact">اتصل بنا</a> ${FLAGS.vendorsEnabled === false ? '' : '<a href="/vendor">بوابة الشركاء</a> '}<a href="/admin">الإدارة</a></div></footer>`;
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | ${BRAND}</title><meta name="description" content="${esc(desc || 'دعوات زواج ومناسبات إلكترونية بالواتساب والباركود وتأكيد الحضور')}">
<script>${BOOT[0]}</script><link rel="preconnect" href="https://fonts.googleapis.com"><script>${BOOT[1]}</script><script>${BOOT[2]}</script>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Noto+Naskh+Arabic:wght@500;600;700&family=Amiri:wght@400;700&family=Cairo:wght@500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css"><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/mobile.css"><link rel="stylesheet" href="/demo-mode.css"><script src="/demo-storage.js" data-demo="${process.env.ARRHIBO_DEMO_INSTANCE === '1' ? '1' : '0'}"></script></head>
<body>${nav}<main>${body}</main>${foot}${bare ? '' : waFloat()}
<script id="data" type="application/json">${json(data || {})}</script><script src="/app.js"></script><script src="/demo-mode.js"></script>${[].concat(script || []).map(x => `<script src="/${x}.js"></script>`).join('')}</body></html>`;
}

const money = n => Number(n).toLocaleString('en', { maximumFractionDigits: 2 });
const card = (a, base) => `<a class="card art" href="/${base}/${esc(a.slug)}"><span class="ic"><i class="${esc(a.icon || 'fa-solid fa-feather')}"></i></span><h3>${esc(a.title)}</h3><p>${esc(a.excerpt)}</p><span class="more">التفاصيل ←</span></a>`;

const PHONE = require('./views-phone');
const CP = require('./category-pages');
const FAQ = require('./faq');
const LEGAL = require('./legal');
const stars = n => '<span class="stars" aria-label="' + n + ' من 5">' + '★'.repeat(n) + '☆'.repeat(5 - n) + '</span>';
const reviewsHtml = list => list.length ? `<section class="sec alt" id="reviews"><div class="head"><h2>آراء عملائنا</h2></div><div class="rv-wrap"><div class="rv" id="rv">${list.map(r => `<figure class="rcard"><div class="rtop"><b>${esc(r.title)}</b>${stars(r.rating)}</div><blockquote>${esc(r.body)}</blockquote></figure>`).join('')}</div>
<div class="rv-nav"><button type="button" id="rv-n" aria-label="التالي">‹</button><button type="button" id="rv-p" aria-label="السابق">›</button></div></div></section>` : '';
const clientsHtml = list => list.length ? `<section class="sec" id="clients"><div class="head"><h2>جهات تشرفنا بخدمتها</h2></div><div class="logos">${list.map(c => c.image ? `<img src="${esc(c.image)}" alt="${esc(c.title)}" loading="lazy">` : `<span class="logo-t">${esc(c.title)}</span>`).join('')}</div></section>` : '';
const ctaHtml = (href) => `<section class="sec cta"><h2>جاهز ترسل دعوتك؟</h2><a class="btn dark" href="${href}">ابدأ الآن</a></section>`;
const pkgCalc = (p, tag = 'section') => `<${tag} id="calculator" class="sec"><div class="head"><h2>حاسبة الباقة الذكية</h2><p>حدد عدد الضيوف (يبدأ من ${p.minInvites} دعوة) واختر الميزات، وستظهر التكلفة النهائية فوراً.</p></div>
<div class="calc" id="calc"><div class="calc-c"><label class="lbl">عدد الدعوات</label>
<div class="rng"><input type="number" id="inv" min="${p.minInvites}" max="5000" value="150"><input type="range" id="invr" min="${p.minInvites}" max="2000" step="10" value="150"></div>
<label class="lbl">نوع الخدمة</label><div class="opts" id="plans">
<button data-plan="whatsapp"><b>واتساب فقط</b><small>بدون باركود</small></button>
<button data-plan="qr_whatsapp" class="on"><b>واتساب + باركود</b><small>الأكثر طلباً ★</small></button>
<button data-plan="system"><b>نظام البوابة فقط</b><small>ماسح وتوزيع</small></button></div>
<label class="lbl">عدد المرافقين لكل مدعو</label><input type="number" id="comp" min="0" max="10" value="1"></div>
<aside class="sum"><h3>ملخص الباقة</h3><div id="lines"></div><div class="tot"><span>الإجمالي</span><b id="total">0</b><small>ريال سعودي</small></div>
<a class="btn dark wide" id="go" href="/checkout">تأكيد الطلب والدفع</a><p class="pay"><i class="fa-regular fa-credit-card"></i> مدى · Visa · Apple Pay · تحويل بنكي</p></aside></div></${tag}>`;
const V = require('./views-vendors')({ layout, esc, money, card, pkgCalc, PHONE, CP });
const pages = {
  ...V.pages,
  landing: ({ data, user }) => {
    const p = data.pricing, vOn = p.vendorsEnabled && data.cats.length, einv = vOn ? '/category/e-invitations' : '/checkout';
    const steps = CP.STEPS.map((s, i) => `<div class="card step"><span class="num">${i + 1}</span><span class="ic"><i class="${s[0]}"></i></span><h3>${s[1]}</h3><p>${s[2]}</p></div>`).join('');
    return layout('منصة متكاملة لحفلات الأفراح والمناسبات الرسمية والاجتماعية', `
<section class="herob"><div class="herob-h"><span class="pill"><i class="fa-solid fa-shield-check"></i> منصة متكاملة لحفلات الأفراح والمناسبات الرسمية والاجتماعية</span>
<h1>مناسبتكم من <span class="al-a">الألف</span> إلى <span class="al-y">الياء</span> ..<br><em>من الدعوة إلى مغادرة الضيف،</em> بلمسة راقية</h1>
<p>اختر نوع فعاليتك، ونوفّر لك الأدوات التي تحتاجها لإدارة ضيوفك من الدعوة حتى الحضور بسهولة.</p></div>
<div class="herob-in"><picture><source srcset="/img/hero.webp" type="image/webp"><img src="/img/hero.png" width="1490" height="670" alt="الفعاليات والمؤتمرات والمناسبات الخاصة"></picture>
<span class="hero-txt" aria-hidden="true"></span><span class="hero-gold" aria-hidden="true"></span>
<span class="ht ht-ev-t">الفعاليات والمؤتمرات</span><span class="ht ht-ev-d">إدارة متكاملة لدعوات الحضور والمتابعة.</span><span class="ht ht-ev-b">استكشف الخدمة <i class="fa-solid fa-chevron-left"></i></span>
<span class="ht ht-pr-t">مناسبات خاصة</span><span class="ht ht-pr-d">أفراح زواج، تخرج، مواليد، وتجمعات عائلية بتنظيم راقٍ.</span><span class="ht ht-pr-b">استكشف الخدمة <i class="fa-solid fa-chevron-left"></i></span>
<span class="ht ht-p0">دعوة إلكترونية</span><span class="ht ht-p1">تشرف بدعوتكم لحضور</span><span class="ht ht-p2">حفل زفاف</span><span class="ht ht-p3">السبت، 12 ديسمبر 2026</span><span class="ht ht-p4">8:00 مساءً</span><span class="ht ht-p5">قاعة لؤلؤة - الرياض</span><span class="ht ht-p6">تأكيد الحضور</span>
<span class="ht ht-go">جهّز دعوتك الآن</span><span class="ht ht-sv">تصفّح الخدمات</span>
<a class="hs hs-ev" data-occ="event" href="/checkout?plan=system" aria-label="الفعاليات والمؤتمرات"></a><a class="hs hs-pr" data-occ="private" href="/designs" aria-label="مناسبات خاصة"></a>
<a class="hs hs-go" href="${einv}" aria-label="جهّز دعوتك الآن"></a>${vOn ? '<a class="hs hs-sv" href="#services" aria-label="تصفح الخدمات"></a>' : ''}</div></section>
<section class="hero2"><div class="hero2-h"><span class="pill"><i class="fa-solid fa-shield-check"></i> منصة متكاملة لحفلات الأفراح والمناسبات الرسمية والاجتماعية</span>
<h1>مناسبتكم من <span class="al-a">الألف</span> إلى <span class="al-y">الياء</span> ..<br><em>من الدعوة إلى مغادرة الضيف،</em> بلمسة راقية</h1>
<p>اختر نوع فعاليتك، ونوفّر لك الأدوات التي تحتاجها لإدارة ضيوفك من الدعوة حتى الحضور بسهولة.</p></div>
<div class="occ"><div class="occ-phone" aria-hidden="true">${PHONE()}</div>
<a class="occard" href="/designs" data-occ="private"><span class="occ-img occ-a"><i class="fa-solid fa-ring"></i></span><h3>مناسبات خاصة</h3><p>أفراح، تخرج، مواليد، ومناسبات العائلة — دعوات واتساب، تأكيد الحضور، باركود الدخول ومتابعة الردود.</p><span class="more">اعرف أكثر ←</span></a>
<a class="occard" href="/checkout?plan=system" data-occ="event"><span class="occ-img occ-b"><i class="fa-solid fa-people-group"></i></span><h3>الفعاليات والمؤتمرات</h3><p>قوائم مدعوين، ماسح بوابة بلا تطبيق، إدارة المرافقين وتقارير الحضور لحظة بلحظة.</p><span class="more">اعرف أكثر ←</span></a>
<i class="fa-solid fa-paper-plane occ-plane" aria-hidden="true"></i></div>
<div class="hero2-f">${vOn ? '<a class="btn out" href="#services">تصفح الخدمات</a>' : ''}<a class="btn gold" href="${einv}">${p.freeEnabled ? 'أرسل دعوتك الآن' : 'جهّز دعوتك'}</a></div></section>

${vOn ? `<section id="services" class="sec"><div class="head"><span class="pill">خدمات متكاملة</span><h2>كل ما تحتاجه لمناسبتك في مكان واحد</h2><p>لكل خدمة صفحتها الخاصة بالشركاء المعتمدين والأسعار وحاسبة تكلفة ذكية.</p></div>
<div class="grid4">${data.cats.map(c => `<a class="card cat" href="/category/${esc(c.slug)}"><span class="ic"><i class="${esc(c.icon)}"></i></span><h3>${esc(c.label)}</h3><p>${esc(CP.desc(c))}</p><span class="more">استعرض الخدمة ←</span></a>`).join('')}</div></section>` : ''}

<section class="sec alt"><div class="head"><span class="pill">بسيطة وواضحة</span><h2>كيف تعمل المنصة؟</h2></div><div class="grid3">${steps}</div></section>

<section class="sec"><div class="band"><div><span class="pill"><i class="fa-brands fa-whatsapp"></i> خدمة المنصة</span><h2>دعوات إلكترونية بالواتساب والباركود</h2>
<p>أرسلوا الدعوات باسم كل مدعو، وتابعوا تأكيدات الحضور لحظة بلحظة، ونظّموا دخول الضيوف عند البوابة بباركود فريد وآمن لكل ضيف.</p>
<ul class="ticks"><li>باركود ذكي مانع للتكرار</li><li>تأكيد الحضور</li><li>ماسح بوابة بلا تطبيق</li></ul></div>
<div class="row">${p.freeEnabled ? '<a class="btn dark" href="/checkout?plan=free">أرسل دعوتك الآن</a>' : ''}<a class="btn gold" href="${einv}${vOn ? '#calculator' : ''}">احسب تكلفة الباقة</a></div></div></section>

${vOn && data.vendors.length ? `<section class="sec alt" id="partners"><div class="head"><span class="pill">شركاؤنا المعتمدون</span><h2>أبرز مزودي الخدمات</h2><p>صور وأسعار ومدد تجهيز واضحة، وبخصومات لعملاء المنصة.</p></div>
<div class="grid3">${data.vendors.map(V.vcard).join('')}</div><p style="text-align:center;margin-top:20px"><a class="btn dark" href="/vendors">تصفح دليل الخدمات</a></p></section>` : ''}

<section class="sec"><div class="head"><span class="pill">راحة بال تامة</span><h2>لماذا يختارنا أصحاب المناسبات الراقية؟</h2></div>
<div class="grid3"><div class="card"><span class="ic"><i class="fa-solid fa-shield-halved"></i></span><h3>شركاء معتمدون</h3><p>لا يظهر أي شريك في الدليل قبل مراجعة فريقنا لبياناته وأعماله واعتماده.</p></div>
<div class="card"><span class="ic"><i class="fa-solid fa-calculator"></i></span><h3>أسعار شفافة</h3><p>حاسبة ذكية لكل خدمة تُظهر التكلفة التقديرية فوراً قبل التواصل مع أي شريك.</p></div>
<div class="card"><span class="ic"><i class="fa-brands fa-whatsapp"></i></span><h3>تواصل مباشر</h3><p>تواصل مع الشريك عبر واتساب بتفاصيل طلبك جاهزة، دون وسطاء.</p></div></div></section>
<section class="sec alt"><div class="head"><span class="pill">الدليل الإرشادي</span><h2>أحدث موضوعات الدليل الإرشادي</h2><p>إرشادات وأفكار عملية تعينك على تنظيم حفل زفافك ومناسبتك بثقة.</p></div><div class="grid3">${data.articles.map(a => `<a class="card" href="/blog/${esc(a.slug)}"><small>${esc(a.category)}</small><h3>${esc(a.title)}</h3><p>${esc(a.excerpt)}</p></a>`).join('')}</div></section>
${reviewsHtml(data.reviews || [])}
${clientsHtml(data.clients || [])}
${FAQ.html(p)}
${vOn ? '<section class="sec"><div class="band"><div><h2>هل تقدّم خدمة للأفراح؟</h2><p>سجّل نشاطك كشريك، وارفع صورك وأسعارك، وسيصل إليك العملاء مباشرة عبر الواتساب.</p></div><div class="row"><a class="btn dark" href="/vendor">انضم كشريك</a></div></div></section>' : ''}
${ctaHtml(einv)}`,
      { data: { pricing: p }, script: 'landing', user });
  },

  designs: ({ user }) => layout('تصاميم الدعوات', '<section class="sec"><div class="head"><h2>تصاميم الدعوات</h2><p>اختر التصميم الأقرب لمناسبتك، ثم عدّل النصوص واعتمده وأرسله.</p></div><div class="kindsw" id="gal-occ"></div><div class="chips" id="gal-chips"></div><div class="tplgrid gal" id="gal">جاري التحميل…</div></section>', { script: 'designs', user, desc: 'معرض تصاميم الدعوات الإلكترونية للأفراح والمناسبات' }),

  checkout: ({ user }) => layout('إتمام الطلب', `<section class="sec narrow"><div class="head"><h2>إتمام الطلب</h2></div><div id="app" class="panel">جاري التحميل…</div></section>`, { script: ['otp', 'checkout'], user }),
  login: ({ user }) => layout('دخول المضيف', `<section class="sec narrow"><div class="panel"><h2>تسجيل الدخول</h2><p>أدخل رقم جوالك أو بريدك الإلكتروني لنرسل لك رمز التحقق. إن لم يكن لديك حساب سننشئه لك مباشرة.</p><div id="otp"></div></div></section>`, { script: ['otp', 'login'], user }),
  dashboard: ({ user }) => layout('لوحة مناسبتي', `<section class="sec"><div id="app">…</div></section>`, { script: ['otp', 'order-view', 'dashboard'], data: { user }, user }),
  print: ({ data }) => layout('طباعة البطاقات', `<div class="noprint"><button class="btn dark" data-print>طباعة</button></div><div class="sheet">${data.guests.map(g => `<div class="pcard"><div class="bism">${esc(data.event.title)}</div><h3>${esc(g.name)}</h3><p>${g.companions ? `+ ${g.companions} مرافق` : 'فرد'}</p><img src="/qr/${esc(g.token)}.svg" alt=""></div>`).join('')}</div>`, { bare: true }),
  distribute: ({ data, user }) => layout('الإرسال', `<section class="sec"><div id="app">…</div></section>`, { script: ['design-common', 'distribute'], data, user }),
  design: ({ data, user }) => layout('تصميم الدعوة', `<section class="sec"><div id="app">…</div></section>`, { script: ['design-common', 'design'], data, user }),
  pass: ({ data }) => layout('بطاقة الدعوة', `<div id="app" class="passwrap">…</div>`, { bare: true, data, script: 'pass' }),
  scanner: ({ data }) => layout('ماسح البوابة', `<div id="app" class="scanwrap">…</div>`, { bare: true, data, script: 'scanner' }),
  adminlogin: () => layout('الإدارة', `<section class="sec narrow"><div class="panel"><h2>دخول الإدارة</h2><p>أدخل رقم جوالك أو بريدك الإلكتروني المسجّل كمدير لنرسل لك رمز التحقق.</p><div id="otp"></div></div></section>`, { script: ['otp', 'adminlogin'] }),
  admin: () => layout('لوحة الإدارة', `<section class="sec"><div id="app">…</div></section>`, { script: ['design-common', 'media', 'media-admin', 'offered', 'card-models-admin', 'admin-offers', 'admin-ops', 'admin-access', 'admin-customers', 'admin-settings', 'admin-fees', 'admin-settlements', 'admin-refunds', 'admin-disputes', 'admin-invoices', 'admin-finance', 'admin-governance', 'admin-security', 'admin-partners', 'admin-legal-flow', 'admin'] }),
  list: ({ data, user }) => layout(data.type === 'service' ? 'خدماتنا' : 'الدليل الإرشادي', `<section class="sec"><div class="head"><span class="pill">${data.type === 'service' ? 'حلول متكاملة' : 'مقالات وإرشادات'}</span><h2>${data.type === 'service' ? 'خدماتنا' : 'الدليل الإرشادي'}</h2><p>${data.type === 'service' ? 'كل ما تحتاجه لإرسال دعواتك وتنظيم مناسبتك في مكان واحد.' : 'إرشادات عملية لتخطيط حفل الزفاف وتنظيم الضيوف وصياغة الدعوات.'}</p></div><div class="grid3">${data.items.map(a => card(a, data.type === 'service' ? 'services' : 'blog')).join('')}</div></section>`, { user }),
  article: ({ data: { a }, user }) => layout(a.title, `<article class="sec narrow prose"><small>${esc(a.category)} · ${a.reading_time} دقائق قراءة</small><h1>${esc(a.title)}</h1>${a.content}
${a.faqs.length ? `<h2>أسئلة شائعة</h2>${a.faqs.map(f => `<details><summary>${esc(f.question)}</summary><p>${esc(f.answer)}</p></details>`).join('')}` : ''}
<p><a class="btn gold" href="${esc(a.cta_url)}">${esc(a.cta_text)}</a></p></article>`, { user, desc: a.excerpt }),
  legal: ({ data, user }) => layout(LEGAL.title(data.which), LEGAL.html(data.which, BRAND, data.saved), { user }),
  widget: ({ data }) => layout('الدفع الآمن', `<section class="sec narrow"><div class="panel"><h2>الدفع الآمن</h2><p>المبلغ: <b>${esc(data.amount)} ر.س</b></p>
<script src="${esc(data.script)}"></script><form action="${esc(data.action)}" class="paymentWidgets" data-brands="${esc(data.brands)}"></form></div></section>`, { bare: true }),
  track: ({ user }) => layout('تتبّع طلبك', `<section class="sec narrow"><div class="head"><span class="pill">متابعة الطلب</span><h2>أين وصل طلبك؟</h2><p>أدخل رقم الطلب (مثل ARB-2026-000123) ورقم الجوال الذي سجّلت به.</p></div>
<form class="panel" id="tf"><label class="f">رقم الطلب<input name="ref" dir="ltr" required placeholder="ARB-2026-000123"></label><label class="f">رقم الجوال<input name="phone" dir="ltr" required placeholder="05xxxxxxxx"></label><button class="btn dark wide">تتبّع</button><p class="err" id="terr"></p></form><div id="tres"></div></section>`, { script: ['order-view', 'track'], user }),
  contact: ({ user }) => layout('اتصل بنا', `<section class="sec narrow"><div class="head"><span class="pill">نسعد بسماعك</span><h2>اتصل بنا</h2><p>للاستفسارات والمقترحات، اترك رسالتك وسنعود إليك.</p></div>
<form class="panel" id="cf" novalidate><label class="f">نوع الرسالة<select name="kind"><option value="inquiry">استفسار</option><option value="suggestion">مقترح</option></select></label>
<label class="f">الاسم<input name="name" maxlength="80" autocomplete="name" value="${esc((user && user.name) || '')}" required></label>
<label class="f">رقم الجوال أو البريد الإلكتروني<input name="contact" maxlength="120" dir="ltr" value="${esc((user && (user.email || user.phone)) || '')}" required></label>
<label class="f">الرسالة<textarea name="message" rows="6" maxlength="2000" required></textarea></label>
<input name="website" tabindex="-1" autocomplete="off" class="hp" aria-hidden="true">
<button type="submit" class="btn dark wide">إرسال</button><p class="err" id="cmsg"></p></form></section>`, { script: 'contact', user, desc: 'تواصل معنا للاستفسارات والمقترحات' }),
  notfound: () => layout('غير موجود', '<section class="sec narrow"><div class="panel"><h2>الصفحة غير موجودة</h2><a class="btn dark" href="/">الرئيسية</a></div></section>'),
};
exports.BOOT = BOOT;
exports.page = (name, o) => { FLAGS = (o.req && o.req.flags) || {}; return pages[name](o); };
