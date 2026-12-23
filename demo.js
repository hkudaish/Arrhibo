'use strict';
// Demo / test data for every section of the app (vendors with photos+video+audio, hosts, events, guests, orders,
// bank-transfer review, marketer + commissions, scan log). Everything is tagged by phone prefix so it can be removed cleanly:
//   vendors  phone 9665999000NN     hosts / marketers  phone 9665998000NN     (password for all demo accounts: demo1234)
const crypto = require('node:crypto');
const assets = require('./demo-assets');

const VP = '9665999000', UP = '9665998000', PASS = 'demo1234';
const buf = b64 => Buffer.from(b64, 'base64');
const tok = () => crypto.randomBytes(8).toString('hex');

// [category, name, city, about, from, to, unit, leadDays, deposit%, area, instagram, discount, packages, terms, status, {video, audio}]
const VENDORS = [
  ['zaffat', 'فرقة الأصالة للزفات', 'الرياض', 'فرقة زفات نسائية بأداء تراثي وعصري، خبرة تتجاوز 12 عاماً في حفلات الرياض والمنطقة الوسطى. نقدّم الزفة الافتتاحية وزفة الدخول وفقرات الرقص الشعبي.', 2500, 6000, 'للحفل', 7, 30, 'الرياض والقصيم', 'alasala_zaffat', 'خصم 10% لعملاء المنصة',
    [['زفة الدخول', 2500, 'زفة واحدة 20 دقيقة مع 4 أفراد'], ['الباقة الكاملة', 4500, 'زفة دخول + فقرة رقص + ختام'], ['VIP', 6000, '8 أفراد وإضاءة خاصة وصوتيات']], 'العربون 30% غير مسترد قبل الموعد بأقل من 72 ساعة.', 'approved', { video: 1, audio: 1 }],
  ['zaffat', 'زفات ليالي الخليج', 'الدمام', 'زفات خليجية وحجازية بصوتيات احترافية وتنسيق كامل مع منظمة الحفل. نوفّر نماذج صوتية قبل الحجز.', 1800, 4200, 'للحفل', 5, 25, 'المنطقة الشرقية', 'layali_gulf', '',
    [['زفة بسيطة', 1800, 'فرقة من 3 أفراد'], ['زفة مميزة', 3200, 'فرقة من 6 أفراد + إضاءة']], 'يُحجز الموعد بعد دفع العربون.', 'approved', { audio: 1 }],
  ['wedding-prep', 'لمسة فرح لتجهيز الحفلات', 'جدة', 'تجهيز كامل للحفل: الكوشة والإضاءة والتنسيق والضيافة. نصمّم حفلك بثيم يعبّر عن ذوقكم ونتولى التنفيذ حتى آخر لحظة.', 8000, 45000, 'للحفل', 30, 40, 'جدة ومكة والطائف', 'lamset_farah', 'خصم 5% لعملاء المنصة',
    [['كوشة وإضاءة', 8000, 'كوشة + إنارة القاعة'], ['تجهيز متكامل', 22000, 'كوشة + ضيافة + ورد + تنسيق'], ['فخامة كاملة', 45000, 'كل التفاصيل + مشرفة طوال الحفل']], 'العربون 40%، والباقي قبل الحفل بأسبوع.', 'approved', { video: 1 }],
  ['wedding-prep', 'قصر الأحلام للتنظيم', 'الرياض', 'منظمو أفراح بخبرة طويلة، ندير الحفل من الاستقبال إلى الختام ونتنسق مع القاعة والموردين نيابةً عنكم.', 6000, 30000, 'للحفل', 21, 30, 'الرياض', 'qasr_ahlam', '',
    [['إدارة حفل', 6000, 'تنسيق يوم الحفل فقط'], ['تنظيم شامل', 18000, 'من التخطيط حتى الختام']], 'يُرجى الحجز قبل 3 أسابيع على الأقل.', 'approved', {}],
  ['wedding-cards', 'مطبعة الورقة الذهبية', 'الرياض', 'كروت أفراح فاخرة بطباعة ذهبية وحفر ليزر وأظرف مبطّنة. نصمّم الكرت حسب هويتكم ونسلّمه جاهزاً.', 4, 25, 'للكرت', 10, 50, 'التوصيل لكل مدن المملكة', 'golden_paper_sa', 'خصم 8% على الطلبات فوق 200 كرت',
    [['كرت عادي', 4, 'طباعة ملونة ورق 300 جم'], ['كرت ذهبي', 12, 'طباعة ذهبية + ظرف'], ['كرت فاخر', 25, 'حفر ليزر + صندوق هدية']], 'الحد الأدنى للطلب 100 كرت.', 'approved', {}],
  ['wedding-cards', 'تصاميم وهمسة', 'جدة', 'تصميم وطباعة كروت الأفراح والمناسبات بأسلوب عصري، مع تصاميم حصرية لا تتكرر.', 3, 15, 'للكرت', 6, 40, 'جدة وتوصيل للمملكة', 'tasamim_hamsa', '',
    [['تصميم حصري', 350, 'تصميم فقط دون طباعة'], ['تصميم + طباعة 150 كرت', 1100, 'تصميم وطباعة وتسليم']], 'التعديلات: ثلاث جولات مجانية.', 'approved', {}],
  ['e-invitations', 'دعوة نت', 'الرياض', 'دعوات إلكترونية متحركة بفيديو قصير وموسيقى، تُرسل عبر واتساب. نصمّم الدعوة خلال يومين فقط.', 250, 900, 'للدعوة', 2, 50, 'عن بُعد لكل المملكة', 'daawa_net', 'خصم 15% لعملاء المنصة',
    [['دعوة صورة', 250, 'تصميم ثابت'], ['دعوة فيديو', 600, 'فيديو 20 ثانية مع موسيقى'], ['دعوة تفاعلية', 900, 'صفحة دعوة مع خريطة وتأكيد حضور']], 'تُسلَّم الملفات خلال 48 ساعة من اعتماد التصميم.', 'approved', { video: 1 }],
  ['e-invitations', 'استوديو النقش الرقمي', 'الخبر', 'دعوات رقمية فاخرة بتصاميم مستوحاة من الفن الإسلامي والخط العربي.', 200, 700, 'للدعوة', 3, 50, 'عن بُعد', 'naqsh_digital', '',
    [['دعوة مخصصة', 200, 'تصميم باسم العروسين'], ['دعوة + شعار', 700, 'مع تصميم شعار للعروسين']], 'يُدفع المبلغ كاملاً قبل البدء.', 'approved', {}],
  ['flowers', 'ورود الربيع', 'الرياض', 'باقات وكوش ورد طبيعي ومستورد، وتنسيق مداخل القاعات والطاولات. نضمن طزاجة الورد يوم الحفل.', 250, 12000, 'للباقة / للكوشة', 3, 30, 'الرياض', 'rabee_flowers', 'خصم 10% لعملاء المنصة',
    [['باقة العروس', 250, 'باقة يدوية 12 وردة'], ['تنسيق طاولات', 3000, '10 طاولات بتنسيق موحّد'], ['كوشة ورد', 12000, 'كوشة كاملة بورد طبيعي']], 'يُحجز الورد قبل الحفل بثلاثة أيام على الأقل.', 'approved', {}],
  ['flowers', 'بتلات الفرح', 'جدة', 'ورد مجفّف وطبيعي وتنسيقات فاخرة للمناسبات.', 180, 8000, 'للتنسيق', 2, 30, 'جدة', 'batalat_farah', '',
    [['باقة صغيرة', 180, 'باقة يدوية'], ['تنسيق ممر', 4500, 'ممر الدخول بالورد']], 'لا يُسترد العربون بعد توريد الورد.', 'pending_review', {}],
  ['chocolate', 'شوكولاتة الدار', 'الرياض', 'توزيعات شوكولاتة فاخرة بعلب مخصصة باسم العروسين وشعار الحفل. نصنع الشوكولاتة يدوياً بأجود الأنواع.', 8, 40, 'للقطعة', 5, 50, 'التوصيل داخل الرياض', 'dar_chocolate', 'خصم 5% على الكميات الكبيرة',
    [['علبة صغيرة', 8, '3 قطع'], ['علبة متوسطة', 18, '6 قطع'], ['علبة فاخرة', 40, '12 قطعة مع شريط وبطاقة']], 'الحد الأدنى 50 علبة.', 'approved', {}],
  ['chocolate', 'حلوى العروسين', 'الدمام', 'توزيعات حلويات وتمور مغلّفة بأناقة، وبوفيهات حلى للحفلات.', 6, 30, 'للقطعة', 4, 40, 'الدمام والخبر', 'halwa_aroosain', '',
    [['توزيعة تمر', 6, 'علبة تمر فاخر'], ['بوفيه حلى', 2500, 'ركن حلى للضيوف']], 'تُسلَّم الطلبات قبل الحفل بيوم.', 'approved', {}],
  ['dresses', 'فساتين لمسة', 'جدة', 'تصميم وتفصيل فساتين الزواج والسهرات بأقمشة مستوردة، وتعديلات المقاس مجانية حتى يوم الحفل.', 1500, 9000, 'للفستان', 14, 40, 'جدة ومكة', 'lamsa_dresses', 'خصم 10% لعملاء المنصة',
    [['فستان سهرة', 1500, 'تفصيل حسب المقاس'], ['فستان زواج', 6000, 'تصميم خاص مع طرحة'], ['إطلالة كاملة', 9000, 'فستان + فستان سهرة ثانٍ']], 'لا يُسترد العربون بعد قص القماش.', 'approved', { video: 1 }],
  ['dresses', 'أزياء الملكة', 'الرياض', 'أحدث فساتين السهرة والزواج بتصاميم عالمية وخدمة تأجير وبيع.', 900, 7000, 'للفستان', 7, 30, 'الرياض', 'queen_fashion', '',
    [['تأجير', 900, 'ليوم واحد مع تعديل'], ['بيع', 4500, 'فستان جاهز بتعديلات مجانية']], 'يتطلب التأجير تأميناً مستردّاً.', 'pending_review', {}],
];

// Smart-calculator prices per category (see calc-templates.js); the second partner in a category is ~15% cheaper.
const CALC = {
  zaffat: { base: 1500, 'type.recorded': 0, 'type.live': 1800, 'type.mixed': 2600, hours: 400, shila: 900, sound: 700, video: 1200 },
  'wedding-prep': { guests: 25, 'level.classic': 4000, 'level.lux': 9000, 'level.royal': 18000, kosha: 6000, entrance: 3500, lighting: 2500, hosp: 18 },
  'wedding-cards': { cards: 4, 'paper.fine': 0, 'paper.velvet': 6, 'paper.acrylic': 14, names: 1.5, wax: 3, design: 350 },
  'e-invitations': { 'design.still': 250, 'design.motion': 450, 'design.video': 700, names: 2, en: 120, rev: 80, urgent: 150 },
  flowers: { bouquet: 350, tables: 280, bout: 35, kosha: 9000, car: 700 },
  chocolate: { pcs: 6, 'pack.box': 4, 'pack.bag': 3, 'pack.glass': 7, print: 1, tray: 450, delivery: 150 },
  dresses: { 'svc.rent': 900, 'svc.buy': 4500, 'svc.custom': 6500, alter: 300, veil: 650, evening: 1500, delivery: 100 },
};
const seen = {};
const calcFor = cat => { const k = seen[cat] = (seen[cat] || 0) + 1, f = k > 1 ? 0.85 : 1, c = CALC[cat] || {};
  return JSON.stringify(Object.fromEntries(Object.entries(c).map(([n, v]) => [n, v < 20 ? Math.round(v * f * 2) / 2 : Math.round(v * f / 10) * 10]))); };

const GUESTS = [ // [name, companions, rsvp, wish, wa_status, entered]
  ['عبدالله الحربي', 2, 'yes', 'ألف مبروك، الله يتمم لكم على خير', 'read', 3], ['منى السبيعي', 1, 'yes', 'مبارك لكم الفرح', 'read', 2], ['سلطان الدوسري', 0, 'yes', '', 'delivered', 1],
  ['هيفاء القحطاني', 2, 'yes', 'بالرفاء والبنين', 'read', 1], ['ناصر العتيبي', 1, 'no', 'أعتذر لظرف سفر، مبارك لكم', 'read', 0], ['ريم الشمري', 1, 'pending', '', 'delivered', 0],
  ['فهد المطيري', 2, 'yes', '', 'sent', 0], ['لطيفة الزهراني', 0, 'pending', '', 'sent', 0], ['بندر الغامدي', 1, 'yes', 'الله يسعدكم', 'delivered', 0],
  ['أمل العنزي', 2, 'no', '', 'failed', 0], ['تركي السهلي', 0, 'pending', '', null, 0], ['جواهر البقمي', 1, 'yes', 'تهانينا القلبية', 'read', 2],
];

const demoOffers = require('./demo-offers');
const BP = demoOffers.BP;

module.exports = (db, hash, OF) => {
  const { q, one, run, ins } = db;
  const daysAgo = n => `now() - interval '${n | 0} days'`;

  async function status() {
    const v = await one("SELECT count(*) c FROM vendors WHERE phone LIKE ?", VP + '%');
    const u = await one("SELECT count(*) c FROM users WHERE phone LIKE ?", UP + '%');
    return { loaded: v.c > 0 || u.c > 0, vendors: v.c, users: u.c, password: PASS };
  }

  async function clear() {
    const U = "SELECT id FROM users WHERE phone LIKE '" + UP + "%'", E = `SELECT id FROM events WHERE user_id IN (${U})`, O = `SELECT id FROM orders WHERE user_id IN (${U})`;
    await run(`DELETE FROM scan_log WHERE event_id IN (${E})`);
    await run(`DELETE FROM payments WHERE order_id IN (${O})`);
    await run(`DELETE FROM commissions WHERE order_id IN (${O}) OR user_id IN (${U})`);
    await run(`DELETE FROM orders WHERE user_id IN (${U})`);
    await run(`DELETE FROM events WHERE user_id IN (${U})`);
    await run(`DELETE FROM sessions WHERE user_id IN (${U})`);
    await run(`DELETE FROM users WHERE phone LIKE '${UP}%'`);
    // offers layer: demo bookings, packages and platform offers first (they reference offers); vendor offers go with their vendors
    await run(`DELETE FROM bookings WHERE customer_phone LIKE '${BP}%'`);
    await run("DELETE FROM packages WHERE title LIKE '%(تجريبي)'");
    await run(`DELETE FROM service_offers WHERE title LIKE '%(تجريبي)'`);
    await run(`DELETE FROM sessions WHERE vendor_id IN (SELECT id FROM vendors WHERE phone LIKE '${VP}%')`);
    await run(`DELETE FROM vendors WHERE phone LIKE '${VP}%'`);
  }

  async function load() {
    await clear();
    const labels = Object.fromEntries((await q('SELECT slug,label FROM vendor_categories')).map(c => [c.slug, c.label]));
    const pass = hash(PASS);

    // ---- vendors with media
    let i = 0; for (const k in seen) delete seen[k];
    for (const [cat, name, city, about, from, to, unit, lead, dep, area, ig, discount, pk, terms, st, media] of VENDORS) {
      i++;
      const id = await ins(`INSERT INTO vendors(name,category,category_label,phone,city,discount_text,commission_rate,sort_order,is_active,pass,status,about,price_from,price_to,price_unit,price_note,lead_days,deposit_pct,service_area,instagram,terms,packages)
        VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?)`, name, cat, labels[cat] || cat, VP + String(i).padStart(2, '0'), city, discount, '10%', i, pass, st, about, from, to, unit, 'الأسعار قبل ضريبة القيمة المضافة', lead, dep, area, ig, terms,
        JSON.stringify(pk.map(([n, p, d]) => ({ name: n, price: p, desc: d }))));
      await run('UPDATE vendors SET calc=? WHERE id=?', calcFor(cat), id);
      const imgs = assets.images[cat] || [];
      let order = 0;
      const attach = (kind, mime, data) => run("INSERT INTO media_assets(entity,entity_id,vendor_id,kind,mime,size,data,sort_order) VALUES('vendor',?,?,?,?,?,?,?)", id, id, kind, mime, data.length, data, ++order);
      for (const k of (i % 2 ? [0, 1, 2] : [1, 2, 0])) if (imgs[k]) await attach('image', 'image/webp', buf(imgs[k]));
      if (media.video) await attach('video', 'video/mp4', buf(assets.video));
      if (media.audio) await attach('audio', 'audio/mpeg', buf(assets.audio));
    }

    // ---- users
    const user = (n, name, extra = {}) => ins('INSERT INTO users(name,phone,pass,ref_code,referred_by,affiliate_commission,affiliate_discount,affiliate_active,created_at) VALUES(?,?,?,?,?,?,?,1,' + daysAgo(extra.age || 10) + ')',
      name, UP + String(n).padStart(2, '0'), pass, extra.code || 'D' + tok().slice(0, 5).toUpperCase(), extra.by || null, extra.commission ?? null, extra.discount ?? null);
    const marketer = await user(1, 'خالد المسوّق (تجريبي)', { code: 'DEMO25', commission: 12, discount: 5, age: 40 });
    const host = await user(2, 'سارة العتيبي (تجريبي)', { by: marketer, age: 20 });
    const host2 = await user(3, 'محمد القحطاني (تجريبي)', { age: 6 });
    const host3 = await user(4, 'نوف الشمري (تجريبي)', { age: 2 });
    const host4 = await user(5, 'ريم الدوسري (تجريبي)', { by: marketer, age: 14 });

    const event = (uid, o) => ins('INSERT INTO events(user_id,title,host_names,date,venue,map_url,message,plan,quota,max_companions,paid,gate_token,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,' + daysAgo(o.age) + ')',
      uid, o.title, o.names, o.date, o.venue, 'https://maps.google.com/?q=24.7136,46.6753', o.msg, o.plan, o.quota, o.comp, o.paid, tok());
    const order = (uid, eid, o) => ins('INSERT INTO orders(user_id,event_id,plan,invites,amount,status,payment_method,bank_sender,bank_ref,admin_note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,' + daysAgo(o.age) + ')',
      uid, eid, o.plan, o.invites, o.amount, o.status, o.method || null, o.sender || null, o.ref || null, o.note || null);

    // main wedding: paid, card, guests, scans
    const e1 = await event(host, { title: 'زفاف فيصل ونورة', names: 'فيصل ونورة', date: '2026-12-18', venue: 'قاعة الفلل – الرياض', plan: 'qr_whatsapp', quota: 150, comp: 2, paid: 1, age: 18, msg: 'يسعدنا حضوركم حفل زفافنا، ولكم جزيل الشكر والتقدير.' });
    const o1 = await order(host, e1, { plan: 'qr_whatsapp', invites: 150, amount: 270, status: 'paid', method: 'card', age: 18 });
    await run("INSERT INTO payments(order_id,provider,ref,status,raw) VALUES(?,?,?,?,?)", o1, 'moyasar', 'demo-' + tok(), 'paid', '{"demo":true}');
    await run('INSERT INTO event_cards(event_id,mime,data) VALUES(?,?,?)', e1, 'image/webp', buf(assets.card));
    const gids = [];
    for (const [name, comp, rsvp, wish, wa, entered] of GUESTS) {
      const gid = await ins("INSERT INTO guests(event_id,name,phone,companions,token,rsvp,wish,sent,entered,entered_at,wa_status,wa_msg_id,wa_error,wa_at) VALUES(?,?,?,?,?,?,?,?,?," + (entered ? "now() - interval '2 hours'" : 'NULL') + ',?,?,?,' + (wa ? "now() - interval '3 days'" : 'NULL') + ')',
        e1, name, '9665' + String(Math.floor(10000000 + Math.random() * 89999999)), comp, tok(), rsvp, wish, wa ? 1 : 0, entered, wa, wa ? 'wamid.demo' + tok() : null, wa === 'failed' ? 'Recipient not in allowed list' : null);
      gids.push([gid, name, comp, entered]);
    }
    for (const [gid, name, comp, entered] of gids) if (entered) {
      await run("INSERT INTO scan_log(event_id,guest_id,guest_name,result,count,ip,note,created_at) VALUES(?,?,?,?,?,?,?,now() - interval '2 hours')", e1, gid, name, 'ok', entered, '203.0.113.7', entered < comp + 1 ? 'دخول جزئي' : null);
    }
    await run("INSERT INTO scan_log(event_id,guest_id,guest_name,result,count,ip,note,created_at) VALUES(?,?,?,?,?,?,?,now() - interval '100 minutes')", e1, gids[0][0], gids[0][1], 'duplicate', 3, '203.0.113.9', 'محاولة تكرار بعد اكتمال الدخول');
    await run("INSERT INTO scan_log(event_id,guest_id,guest_name,result,count,ip,note,created_at) VALUES(?,NULL,NULL,?,0,?,?,now() - interval '80 minutes')", e1, 'invalid', '198.51.100.4', 'باركود غير صالح');

    // free event
    const e2 = await event(host, { title: 'حفل تخرّج ريما', names: 'عائلة العتيبي', date: '2026-11-30', venue: 'استراحة الندى – الرياض', plan: 'free', quota: 50, comp: 1, paid: 1, age: 25, msg: 'ندعوكم لمشاركتنا فرحة التخرّج.' });
    await order(host, e2, { plan: 'free', invites: 50, amount: 0, status: 'paid', method: 'free', age: 25 });
    for (const n of ['أم خالد', 'أبو سعود', 'خالتي مها', 'عمي راشد', 'صديقة ريما']) await run('INSERT INTO guests(event_id,name,phone,companions,token,rsvp) VALUES(?,?,?,?,?,?)', e2, n, '9665' + Math.floor(10000000 + Math.random() * 89999999), 1, tok(), 'pending');

    // bank transfer waiting for review
    const e3 = await event(host2, { title: 'زفاف أحمد وليلى', names: 'أحمد وليلى', date: '2027-01-15', venue: 'قصر الياسمين – جدة', plan: 'whatsapp', quota: 100, comp: 1, paid: 0, age: 6, msg: 'بكل الحب ندعوكم لحضور حفل زفافنا.' });
    await order(host2, e3, { plan: 'whatsapp', invites: 100, amount: 150, status: 'review', method: 'bank', sender: 'محمد بن عبدالله القحطاني', ref: 'TRX-88231945', age: 6 });
    // unpaid order (checkout abandoned)
    const e4 = await event(host3, { title: 'حفل خطوبة نوف', names: 'نوف وعبدالرحمن', date: '2027-02-05', venue: 'فندق الواحة – الخبر', plan: 'qr_whatsapp', quota: 80, comp: 1, paid: 0, age: 2, msg: 'تتشرف عائلة الشمري بدعوتكم لحفل الخطوبة.' });
    await order(host3, e4, { plan: 'qr_whatsapp', invites: 80, amount: 150, status: 'pending', method: 'card', age: 2 });
    // marketer referral with commission
    const e5 = await event(host4, { title: 'زفاف عبدالعزيز وهند', names: 'عبدالعزيز وهند', date: '2027-03-10', venue: 'قاعة اللؤلؤة – الدمام', plan: 'qr_whatsapp', quota: 200, comp: 2, paid: 1, age: 12, msg: 'نسعد بحضوركم ليلة العمر.' });
    const o5 = await order(host4, e5, { plan: 'qr_whatsapp', invites: 200, amount: 340, status: 'paid', method: 'card', age: 12 });
    await run("INSERT INTO payments(order_id,provider,ref,status,raw) VALUES(?,?,?,?,?)", o5, 'tap', 'demo-' + tok(), 'paid', '{"demo":true}');
    await run('INSERT INTO commissions(user_id,order_id,amount) VALUES(?,?,?)', marketer, o1, 32.4);
    await run('INSERT INTO commissions(user_id,order_id,amount) VALUES(?,?,?)', marketer, o5, 40.8);
    await demoOffers(db, OF, VP);
    return status();
  }

  return { status, load, clear };
};
