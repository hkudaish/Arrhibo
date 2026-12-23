'use strict';
// Server-rendered vendor directory pages (listing, detail, portal shell) and shared card helpers.
module.exports = ({ layout, esc, money, card, pkgCalc, PHONE, CP }) => {
  const priceLine = v => v.price_from != null ? `<p class="price">من <b>${money(v.price_from)}</b>${v.price_to != null ? ` إلى <b>${money(v.price_to)}</b>` : ''} ر.س${v.price_unit ? ' · ' + esc(v.price_unit) : ''}</p>` : '';
  const vcard = v => `<a class="card vcard" href="/vendors/${v.id}">${v.cover ? `<img class="vcover" loading="lazy" src="/vmedia/${v.cover}" alt="${esc(v.name)}">` : `<div class="vcover ph"><i class="${esc(v.cat_icon || 'fa-solid fa-store')}"></i></div>`}
<div class="vbody"><small>${esc(v.cat_label || v.category_label || '')}</small><h3>${esc(v.name)}</h3><p class="loc"><i class="fa-solid fa-location-dot"></i> ${esc(v.city || '')}</p>${priceLine(v)}${v.lead_days != null ? `<p class="lead"><i class="fa-regular fa-clock"></i> التجهيز خلال ${v.lead_days} يوم</p>` : ''}${v.discount_text ? `<span class="tag">${esc(v.discount_text)}</span>` : ''}</div></a>`;
  const catChips = (cats, cur) => `<div class="chips"><a class="chip${cur ? '' : ' on'}" href="/vendors">الكل</a>${cats.map(c => `<a class="chip${c.slug === cur ? ' on' : ''}" href="/category/${esc(c.slug)}"><i class="${esc(c.icon)}"></i> ${esc(c.label)}</a>`).join('')}</div>`;

  // Each service has its own landing page: hero, smart calculator, why-us, steps, partners.
  const category = ({ data, user }) => {
    const c = data.cur, P = CP.page(c), partners = data.vendors;
    const einv = P.ownService && data.pricing;
    const vis = einv ? PHONE() : `<div class="stage cvis" aria-hidden="true"><span class="glow g1"></span><span class="glow g2"></span>
<div class="ctile"><i class="${esc(c.icon)}"></i></div>
${partners.slice(0, 3).map((v, i) => v.cover ? `<img class="cimg ci${i}" loading="lazy" src="/vmedia/${v.cover}" alt="">` : '').join('')}
<div class="chip c-a"><i class="fa-solid fa-circle-check"></i> ${esc(P.chips[0])}</div><div class="chip c-b"><i class="fa-solid fa-star"></i> ${esc(P.chips[1])}</div></div>`;
    const calcSec = einv ? pkgCalc(data.pricing) : '';
    // «الأسعار والميزات»: every provider's own offer, priced from one shared specification (see public/offers.js)
    const offersSec = `<div id="cmbox"></div><section id="offers" class="sec${einv ? ' alt' : ''}"><div class="head"><span class="pill">الأسعار والميزات</span><h2>قارن عروض مقدّمي الخدمة</h2><p>حدّد مواصفاتك مرة واحدة، وستُحسب أسعار كل مقدّم خدمة بالمواصفات نفسها، مع توضيح الفروقات والمتاح وغير المتاح.</p></div>
<div class="panel" data-media-from="/api/media/service?slugs=${esc((data.svcs || []).map(s => s.slug).join(','))}" data-media-title="صور ومقاطع من الخدمة" hidden></div>
<div id="ofbox"><div id="ofctl"></div><p class="note" id="ofcount"></p><div class="ofl" id="oflist"><div class="panel">جاري تحميل العروض…</div></div><div id="oftable"></div></div></section><div id="pkbox"></div>`;
    const ownFeatures = einv && data.services && data.services.length ? `<section class="sec alt"><div class="head"><span class="pill">ماذا تقدم المنصة؟</span><h2>منظومة متكاملة لدعوات مناسبتك</h2><p>من تصميم البطاقة إلى إرسالها ومتابعة الحضور وتنظيم الدخول، كل ما تحتاجه في منصة واحدة.</p></div><div class="grid3">${data.services.filter(a => a.slug !== 'vendors-directory' && (!/[?&]plan=free(?:&|$)/.test(a.cta_url || '') || data.pricing.freeEnabled)).map(a => card(a, 'services')).join('')}</div></section>` : '';
    const why = `<section class="sec${einv ? '' : ' alt'}"><div class="head"><span class="pill">راحة بال تامة</span><h2>لماذا تختار ${esc(c.label)} عبر ارحبوا؟</h2></div><div class="grid3">${P.why.map(w => `<div class="card"><span class="ic"><i class="${w[0]}"></i></span><h3>${esc(w[1])}</h3><p>${esc(w[2])}</p></div>`).join('')}</div></section>`;
    const steps = `<section class="sec${einv ? ' alt' : ''}"><div class="head"><span class="pill">بسيطة وواضحة</span><h2>كيف تتم الخدمة؟</h2></div><div class="grid3">${CP.STEPS.map((s, i) => `<div class="card step"><span class="num">${i + 1}</span><span class="ic"><i class="${s[0]}"></i></span><h3>${s[1]}</h3><p>${s[2]}</p></div>`).join('')}</div></section>`;
    const list = `<section class="sec${einv ? '' : ' alt'}" id="partners"><div class="head"><span class="pill">شركاؤنا المعتمدون</span><h2>${einv ? 'مصممو الدعوات من شركائنا' : `شركاؤنا في ${esc(c.label)}`}</h2><p>الأعمال والأسعار ومدد التجهيز، وبخصومات لعملاء المنصة.</p></div>
<div class="grid3">${partners.map(vcard).join('') || '<div class="panel">لا يوجد شركاء في هذا التصنيف حالياً، وسيُضاف الشركاء قريباً.</div>'}</div></section>`;
    const join = `<section class="sec"><div class="band"><div><h2>هل تقدّم خدمة «${esc(c.label)}»؟</h2><p>سجّل نشاطك كشريك، وارفع صورك وأسعارك، وسيصل إليك العملاء مباشرة عبر الواتساب.</p></div><div class="row"><a class="btn dark" href="/vendor">انضم كشريك</a></div></div></section>`;
    const first = einv ? '<a class="btn dark" href="/checkout?plan=qr_whatsapp">جهّز دعوتك الآن</a>' : '';
    return layout(c.label, `<section class="hero"><div class="hero-t"><span class="pill"><i class="${esc(c.icon)}"></i> ${esc(P.pill)}</span>
<h1>${esc(P.h1[0])}<br><em>${esc(P.h1[1])}</em> ${esc(P.h1[2])}</h1><p>${esc(P.lead)}</p>
<ul class="ticks">${P.ticks.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
<div class="row">${first}${calcSec ? `<a class="btn gold" href="#calculator">${esc(P.cta)}</a>` : `<a class="btn gold" href="#partners">تصفح الشركاء</a>`}</div></div>${vis}</section>
${calcSec}${offersSec}${ownFeatures}${why}${steps}${list}${join}`,
      { user, desc: P.desc, script: [...(einv ? ['calc'] : []), 'media', 'landing', 'offers', 'card-models'], data: { ...(einv ? { pricing: data.pricing } : {}), svcs: data.svcs } });
  };

  const pages = {
    category,
    vendors: ({ data, user }) => { const cur = data.cats.find(c => c.slug === data.cur); return layout(cur ? cur.label : 'دليل الخدمات', `<section class="sec"><div class="head"><span class="pill">شركاؤنا المعتمدون</span><h2>${cur ? esc(cur.label) : 'دليل الخدمات'}</h2><p>اختر التصنيف وتصفح الأعمال والأسعار ومدد التجهيز، واحسب تكلفة كل خدمة قبل الحجز.</p></div>${catChips(data.cats, data.cur)}
<div class="grid3">${data.vendors.map(vcard).join('') || '<div class="panel">لا يوجد شركاء في هذا التصنيف حالياً.</div>'}</div>
<p style="text-align:center;margin-top:24px">هل تقدم خدمة للأفراح؟ <a class="more" href="/vendor">سجّل كشريك وارفع أعمالك</a></p></section>`, { user, desc: 'دليل مزودي خدمات حفلات الزواج: زفات، تجهيز حفلات، كروت، دعوات إلكترونية، ورود، شوكولاتة، فساتين.' }); },

    vendor: ({ data: { v }, user }) => {
      const row = (k, val) => val || val === 0 ? `<div class="ln"><span>${k}</span><b>${val}</b></div>` : '';
      const wa = `https://wa.me/${esc(v.phone)}?text=${encodeURIComponent('السلام عليكم، تواصلت معكم عبر ارحبوا بخصوص: ' + v.name)}`;
      return layout(v.name, `<section class="sec"><div class="vhead"><div class="vback"><a class="btn out sm" href="/vendors"><i class="fa-solid fa-arrow-right"></i> العودة إلى دليل الخدمات</a>${v.cat_label ? `<a class="more" href="/category/${esc(v.category)}">${esc(v.cat_label)}</a>` : ''}</div><h1>${esc(v.name)}</h1><p class="loc"><i class="fa-solid fa-location-dot"></i> ${esc(v.city || '')}${v.service_area ? ' · ' + esc(v.service_area) : ''}</p>
${v.live ? '' : '<p class="notice">معاينة: هذه الصفحة غير ظاهرة للعامة بعد (بانتظار اعتماد الإدارة أو موقوفة).</p>'}</div>
<div class="vgrid"><div>
<div class="mg-page" data-media-from="/api/media/vendor/${v.id}" hidden></div>
${v.about ? `<div class="panel"><h3>عن الخدمة</h3><p style="white-space:pre-wrap">${esc(v.about)}</p></div>` : ''}
${v.packages.length ? `<div class="panel"><h3>الباقات</h3><div class="pk">${v.packages.map(p => `<div class="pkg"><b>${esc(p.name)}</b>${p.price != null ? `<span class="price"><b>${money(p.price)}</b> ر.س</span>` : ''}${p.desc ? `<p>${esc(p.desc)}</p>` : ''}</div>`).join('')}</div></div>` : ''}
<div id="cmbox" data-vendor="${v.id}"></div>
${v.terms ? `<div class="panel"><h3>الشروط وسياسة الحجز</h3><p style="white-space:pre-wrap">${esc(v.terms)}</p></div>` : ''}</div>
<aside class="sum"><h3>التفاصيل</h3>${v.price_from != null ? row('السعر', `من ${money(v.price_from)}${v.price_to != null ? ' إلى ' + money(v.price_to) : ''} ر.س${v.price_unit ? ' · ' + esc(v.price_unit) : ''}`) : ''}${row('ملاحظات السعر', esc(v.price_note))}
${row('مدة التجهيز من تاريخ الحجز', v.lead_days != null ? v.lead_days + ' يوم' : '')}${row('عربون الحجز', v.deposit_pct != null ? v.deposit_pct + '%' : '')}${row('منطقة الخدمة', esc(v.service_area))}
${v.discount_text ? `<p><span class="tag">${esc(v.discount_text)}</span></p>` : ''}
<a class="btn dark wide" href="${wa}" target="_blank" rel="noopener"><i class="fa-brands fa-whatsapp"></i> تواصل عبر واتساب</a>
${v.instagram ? `<a class="btn out wide" style="margin-top:8px" href="https://instagram.com/${esc(v.instagram)}" target="_blank" rel="noopener"><i class="fa-brands fa-instagram"></i> @${esc(v.instagram)}</a>` : ''}
<p class="pay">الأسعار تقديرية وتؤكَّد مباشرة مع مقدّم الخدمة.</p></aside></div>${Object.keys(v.calc || {}).length ? `<div class="vcalc"><div class="head"><span class="pill">حاسبة ذكية</span><h2>${esc(v.calcTpl.title)}</h2><p>اختر ما يناسبك وستظهر التكلفة التقديرية فوراً حسب أسعار ${esc(v.name)}.</p></div><div id="vcbox"></div></div>` : ''}</section>`, { user, script: ['media', 'vcalc', 'vendorpage', 'offers', 'card-models'], desc: (v.about || v.name).slice(0, 150), data: { calc: { tpl: v.calcTpl, prices: v.calc || {}, name: v.name, phone: v.phone } } });
    },

    cart: ({ user }) => layout('السلة والحجز', `<section class="sec"><div class="head"><span class="pill">السلة</span><h2>مراجعة العروض وتأكيد الحجز</h2><p>تُعاد مراجعة الأسعار والتوافر قبل التأكيد، وتُثبَّت الأسعار لحظة الحجز.</p></div><div id="cartbox"></div></section>`, { user, script: ['media', 'offers'], data: {} }),

    vendorportal: ({ user }) => layout('بوابة الشركاء', `<section class="sec"><div id="app" class="panel">جاري التحميل…</div></section>`, { script: ['media', 'media-admin', 'otp', 'offered', 'card-models-admin', 'vendor'], user }),
  };
  return { pages, vcard };
};
