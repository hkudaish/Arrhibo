'use strict';
// Hero showcase: a realistic iPhone that rotates between WhatsApp invitations for different occasions.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// theme = CSS class (palette lives in app.css). Everything here is placeholder showcase text.
const SLIDES = [
  { t: 'wed', icon: 'fa-solid fa-ring', chat: 'دعوة زفاف فيصل ونورة', who: 'محمد أحمد', bism: true,
    lead: 'يتشرف فيصل ونورة بدعوتكم لحضور حفل زفافهما', names: 'فيصل & نورة', sub: 'الجمعة 25 سبتمبر · قاعة الفلل – الرياض', orn: 'fa-solid fa-heart', msg: 'تفضلوا ببطاقة الدخول الخاصة بكم وأكدوا الحضور.', cta: 'تأكيد الحضور واستلام بطاقة الدخول' },
  { t: 'grad', icon: 'fa-solid fa-graduation-cap', chat: 'حفل تخرّج ريما', who: 'سلمى خالد', bism: false,
    lead: 'تتشرف عائلة العتيبي بدعوتكم لحضور حفل تخرّج ابنتهم', names: 'ريما العتيبي', sub: 'بكالوريوس الطب · الخميس 12 نوفمبر · قاعة الجامعة – الرياض', orn: 'fa-solid fa-graduation-cap', msg: 'يسعدنا حضوركم ومشاركتنا فرحة التخرّج.', cta: 'تأكيد الحضور' },
  { t: 'baby', icon: 'fa-solid fa-baby', chat: 'استقبال المولود يوسف', who: 'أم عبدالله', bism: false,
    lead: 'يسعد أسرة القحطاني دعوتكم للاحتفاء بقدوم مولودهم', names: 'يوسف', sub: 'السبت 7 نوفمبر · حديقة الورد – جدة', orn: 'fa-solid fa-baby-carriage', msg: 'الحمد لله على سلامة الأم ووصول المولود، بانتظاركم.', cta: 'تأكيد الحضور' },
  { t: 'nat', icon: 'fa-solid fa-tree', chat: 'احتفال اليوم الوطني', who: 'عبدالعزيز', bism: false,
    lead: 'ندعوكم للاحتفال معنا باليوم الوطني السعودي الـ 96', names: 'وطن العزّ والفخر', sub: 'الأربعاء 23 سبتمبر · استراحة النخيل – الرياض', orn: 'fa-solid fa-star', msg: 'أهلاً بكم، سنسعد بحضوركم لنحتفل معاً.', cta: 'تأكيد الحضور' },
];

const slide = (s, i) => `<div class="ps ${s.t}${i ? '' : ' on'}" data-i="${i}">
<div class="wa-top"><i class="fa-solid fa-angle-right"></i><span class="av"><i class="${s.icon}"></i></span><span class="wt"><b>${esc(s.chat)}</b><small>متصل الآن</small></span><i class="fa-solid fa-video"></i><i class="fa-solid fa-phone"></i></div>
<div class="wa-body"><div class="wa-day">اليوم</div>
<div class="bub"><div class="card-i"><span class="corner c1"></span><span class="corner c2"></span>${s.bism ? '<div class="bism">بسم الله الرحمن الرحيم</div>' : ''}<span class="orn"><i class="${s.orn}"></i></span><p class="plead">${esc(s.lead)}</p><div class="names">${esc(s.names)}</div><div class="dt">${esc(s.sub)}</div></div>
<p class="msg">مرحباً بك يا <b>${esc(s.who)}</b> 🌿<br>${esc(s.msg)}</p><span class="tm">9:41 <i class="fa-solid fa-check-double"></i></span></div>
<div class="wa-btn"><i class="fa-solid fa-qrcode"></i> ${esc(s.cta)}</div></div></div>`;

module.exports = () => `<div class="stage" aria-label="نماذج دعوات لمناسبات مختلفة">
<span class="glow g1"></span><span class="glow g2"></span>
<div class="iphone"><span class="btn-a"></span><span class="btn-v1"></span><span class="btn-v2"></span><span class="btn-p"></span>
<div class="bezel"><div class="screen">
<div class="status"><span class="clock">9:41</span><span class="island"><i></i></span><span class="sys"><i class="fa-solid fa-signal"></i><i class="fa-solid fa-wifi"></i><i class="fa-solid fa-battery-full"></i></span></div>
<div class="slides">${SLIDES.map(slide).join('')}</div>
<div class="home"></div><span class="shine"></span></div></div></div>
<div class="pdots" role="tablist">${SLIDES.map((s, i) => `<button type="button" class="${i ? '' : 'on'}" data-go="${i}" aria-label="${esc(s.chat)}"></button>`).join('')}</div></div>`;
