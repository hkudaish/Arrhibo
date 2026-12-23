'use strict';
// Vendor account lifecycle: statuses, review and approval, documents, requested / allowed services, per-vendor capabilities,
// and one gate in front of /api/vendor so nothing commercial happens before approval.
const STATUSES = {
  draft: 'مسودة', pending_review: 'بانتظار المراجعة', needs_info: 'بحاجة إلى استكمال البيانات', pending_approval: 'بانتظار الاعتماد',
  approved: 'معتمد ونشط', rejected: 'مرفوض', suspended: 'موقوف مؤقتًا', inactive: 'غير نشط',
};
// reviewer moves; submitting (draft / needs_info -> pending_review) is the vendor's own step
const MOVES = {
  draft: ['needs_info', 'approved', 'rejected'],
  pending_review: ['needs_info', 'pending_approval', 'approved', 'rejected'],
  needs_info: ['pending_review', 'pending_approval', 'approved', 'rejected'],
  pending_approval: ['needs_info', 'approved', 'rejected'],
  approved: ['suspended', 'inactive'],
  rejected: ['needs_info', 'pending_review'],
  suspended: ['approved', 'inactive'],
  inactive: ['approved'],
};
const NEEDS_NOTE = ['needs_info', 'rejected', 'suspended'];
const PERMS = { profile: 'تعديل الملف والمرفقات', offers: 'إدارة العروض والأسعار', card_models: 'إدارة نماذج البطاقات', orders: 'استقبال الطلبات وتنفيذها' };
const DOC_MAX = 8, DOC_BYTES = 3 * 1024 * 1024;

const arr = v => { if (v == null || v === '') return null; if (Array.isArray(v)) return v; try { const a = JSON.parse(v); return Array.isArray(a) ? a : null; } catch { return null; } };
const txt = (v, n) => String(v ?? '').trim().slice(0, n);
const int = v => parseInt(v, 10) || 0;
const sniffDoc = b => !Buffer.isBuffer(b) || b.length < 16 ? null
  : b.toString('latin1', 0, 5) === '%PDF-' ? 'application/pdf'
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg'
      : b.toString('latin1', 1, 4) === 'PNG' && b[0] === 0x89 ? 'image/png'
        : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;

module.exports = function create({ db, notify, audit, express }) {
  const { q, one, run } = db;
  const review = require('./vendor-review')({ db });
  let app;
  const sync = () => app.locals.offers && app.locals.offers.syncAll(true);
  const serviceIds = async v => {
    const ids = [...new Set((arr(v) || []).map(int).filter(Boolean))].slice(0, 40);
    return ids.length ? (await q('SELECT id FROM services WHERE id = ANY(?::int[]) ORDER BY id', ids)).map(r => r.id) : [];
  };
  const cleanPerms = v => { const a = arr(v); if (!a) return null; const p = a.filter(x => PERMS[x]); return p.length === Object.keys(PERMS).length ? null : JSON.stringify(p); };
  const present = v => ({ ...v, requested_services: arr(v.requested_services) || [], allowed_services: arr(v.allowed_services), perms: arr(v.perms), status: v.status || 'approved' });

  // Change a vendor's status (the single place that does): keeps visibility in step, records it and tells the vendor.
  async function setStatus(req, id, status, note) {
    const v = await one('SELECT id,name,status,requested_services,allowed_services FROM vendors WHERE id=?', id);
    if (!v) return null;
    const active = status === 'suspended' || status === 'inactive' ? 0 : 1;
    const allowed = status === 'approved' && v.allowed_services == null && (arr(v.requested_services) || []).length ? v.requested_services : v.allowed_services;
    await run('UPDATE vendors SET status=?, is_active=?, status_note=?, allowed_services=?, reviewed_at=now(), reviewed_by=? WHERE id=?', status, active, note || null, allowed, req.admin.id, id);
    await sync();
    await audit.record(req, 'vendor.status', 'vendor', id, { from: v.status, to: status, note: note || undefined });
    if (v.status !== status) await notify.vendor(id, 'vendor.' + status, `حالة حسابك في بوابة الشركاء: ${STATUSES[status]}${note ? ' — ' + note : ''}`, '/vendor');
    return status;
  }

  // ---------- gate: mounted on /api/vendor before every vendor route
  const AREA = [[/^\/offers/, 'offers'], [/^\/card-models/, 'card_models'], [/^\/(cases|case-items|bookings)/, 'orders'], [/^\/media\/offer\//, 'offers'], [/^\/media\/card_model\//, 'card_models'], [/^\/(me|media)/, 'profile']];
  async function gate(req, res, next) {
    if (!req.vendorId) return next();                                       // the route itself answers 401
    const path = req.path.toLowerCase(), area = (AREA.find(([re]) => re.test(path)) || [])[1], read = req.method === 'GET' || req.method === 'HEAD';
    if (!area || (read && area !== 'orders')) return next();                // a vendor may always look at their own things
    const v = await one('SELECT status,perms,allowed_services FROM vendors WHERE id=?', req.vendorId);
    if (!v) return next();
    const status = v.status || 'approved', perms = arr(v.perms), refuse = error => res.status(403).json({ error });
    if (area === 'profile') {
      if (status === 'rejected' || status === 'inactive') return refuse(`لا يمكن التعديل وحسابك «${STATUSES[status]}»`);
      if (status === 'approved' && perms && !perms.includes('profile')) return refuse('هذه الصلاحية غير مفعّلة لحسابك');
      return next();
    }
    if (status !== 'approved') return refuse(`يتاح هذا بعد اعتماد حسابك. حالة الحساب الآن: ${STATUSES[status]}`);
    if (perms && !perms.includes(area)) return refuse('هذه الصلاحية غير مفعّلة لحسابك');
    const allowed = arr(v.allowed_services), sid = int((req.body || {}).service_id);
    if (!read && allowed && sid && !allowed.includes(sid)) return refuse('هذه الخدمة ليست ضمن خدماتك المعتمدة، اطلب إضافتها من الإدارة');
    next();
  }

  // ---------- routes
  function mount(application, { auth, needAdmin }) {
    app = application;
    const { needVendor } = auth;
    const docs = id => q('SELECT id,name,mime,size,created_at FROM vendor_documents WHERE vendor_id=? ORDER BY id', id);
    const services = () => q('SELECT id,name_ar AS name,category FROM services WHERE COALESCE(is_active,1)=1 ORDER BY sort_order,id');

    app.get('/api/vendor/account', needVendor, async (req, res) => {
      const v = present(await one('SELECT status,status_note,requested_services,allowed_services,perms,submitted_at,city FROM vendors WHERE id=?', req.vendorId));
      res.json({ ...v, statusLabel: STATUSES[v.status], documents: await docs(req.vendorId), services: await services(), permLabels: PERMS, limits: { documents: DOC_MAX, bytes: DOC_BYTES },
        canSubmit: ['draft', 'needs_info'].includes(v.status) });
    });

    app.put('/api/vendor/services', needVendor, async (req, res) => {
      const ids = await serviceIds((req.body || {}).ids); if (!ids.length) return res.status(400).json({ error: 'اختر خدمة واحدة على الأقل' });
      const v = await one('SELECT name,status,requested_services FROM vendors WHERE id=?', req.vendorId);
      if (['rejected', 'inactive'].includes(v.status)) return res.status(403).json({ error: 'لا يمكن التعديل على هذا الحساب' });
      await run('UPDATE vendors SET requested_services=? WHERE id=?', JSON.stringify(ids), req.vendorId);
      if (v.status === 'approved' && JSON.stringify(ids) !== JSON.stringify(arr(v.requested_services))) await notify.staff('vendors.approve', 'vendor.services', `طلب المورد «${v.name}» تعديل خدماته، راجعها في صفحة الموردين.`, '/admin#vendors');
      res.json({ ok: true, requested_services: ids });
    });

    const RAW = (req, res, next) => express.raw({ type: ['application/pdf', 'image/*'], limit: '4mb' })(req, res, e => e ? res.status(413).json({ error: 'الملف أكبر من الحد المسموح' }) : next());
    app.put('/api/vendor/documents', needVendor, RAW, async (req, res) => {
      const mime = sniffDoc(req.body); if (!mime) return res.status(400).json({ error: 'ارفع ملف PDF أو صورة (JPG أو PNG أو WebP)' });
      if (req.body.length > DOC_BYTES) return res.status(413).json({ error: `الحجم الأقصى ${DOC_BYTES / 1048576} ميجابايت` });
      const v = await one('SELECT status FROM vendors WHERE id=?', req.vendorId);
      if (['rejected', 'inactive'].includes(v.status)) return res.status(403).json({ error: 'لا يمكن التعديل على هذا الحساب' });
      const name = txt(req.query.name, 120).replace(/[\\/\r\n"]/g, '_') || 'مستند';
      const r = await one(`INSERT INTO vendor_documents(vendor_id,name,mime,size,data) SELECT ?::int,?::text,?::text,?::int,?::bytea WHERE (SELECT count(*) FROM vendor_documents WHERE vendor_id=?) < ? RETURNING id`,
        req.vendorId, name, mime, req.body.length, req.body, req.vendorId, DOC_MAX);
      if (!r) return res.status(409).json({ error: `الحد الأقصى ${DOC_MAX} مستندات` });
      res.json({ id: r.id, name, mime });
    });
    app.delete('/api/vendor/documents/:id', needVendor, async (req, res) => {
      const v = await one('SELECT status FROM vendors WHERE id=?', req.vendorId);
      if (!['draft', 'needs_info'].includes(v.status)) return res.status(409).json({ error: 'لا يمكن حذف مستند بعد إرسال الطلب' });
      await run('DELETE FROM vendor_documents WHERE id=? AND vendor_id=?', int(req.params.id), req.vendorId); res.json({ ok: true });
    });
    app.get('/vdoc/:id', async (req, res) => {
      const d = await one('SELECT vendor_id,name,mime,data FROM vendor_documents WHERE id=?', int(req.params.id));
      if (!d || !(req.can('vendors.view') || req.vendorId === d.vendor_id)) return res.sendStatus(404);
      res.set({ 'Content-Type': d.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(d.name)}` }).send(d.data);
    });

    app.post('/api/vendor/submit', needVendor, async (req, res) => {
      const v = await one('SELECT name,city,status,requested_services FROM vendors WHERE id=?', req.vendorId);
      if (!['draft', 'needs_info'].includes(v.status)) return res.status(409).json({ error: 'الطلب مُرسل بالفعل' });
      const missing = [!txt(v.name, 80) && 'اسم النشاط', !txt(v.city, 60) && 'المدينة', !(arr(v.requested_services) || []).length && 'الخدمات المطلوبة', !(await one('SELECT 1 x FROM vendor_documents WHERE vendor_id=?', req.vendorId)) && 'مستند واحد على الأقل (سجل تجاري أو وثيقة عمل حر أو هوية)'].filter(Boolean);
      if (missing.length) return res.status(400).json({ error: 'أكمل أولاً: ' + missing.join('، ') });
      await run("UPDATE vendors SET status='pending_review', submitted_at=now(), status_note=NULL WHERE id=?", req.vendorId);
      await sync();
      await audit.record(req, 'vendor.submit', 'vendor', req.vendorId, { from: v.status });
      await notify.staff('vendors.approve', 'vendor.submitted', `طلب تسجيل مورد بانتظار المراجعة: ${v.name}`, '/admin#vendors');
      await notify.vendor(req.vendorId, 'vendor.pending_review', 'استلمنا طلب تسجيلك، وسنبلغك بنتيجة المراجعة.', '/vendor');
      res.json({ ok: true, status: 'pending_review' });
    });

    // ----- reviewers
    app.get('/api/admin/vendors/:id/documents', needAdmin, async (req, res) => res.json(await docs(int(req.params.id))));
    app.post('/api/admin/vendors/:id/status', needAdmin, async (req, res) => {
      const id = int(req.params.id), to = String((req.body || {}).status || ''), note = txt((req.body || {}).note, 500);
      const v = await one('SELECT status FROM vendors WHERE id=?', id); if (!v) return res.sendStatus(404);
      if (!(MOVES[v.status || 'approved'] || []).includes(to)) return res.status(409).json({ error: `لا يمكن الانتقال من «${STATUSES[v.status] || v.status}» إلى «${STATUSES[to] || to}»` });
      if (NEEDS_NOTE.includes(to) && !note) return res.status(400).json({ error: 'اكتب السبب أو المطلوب، سيصل إلى المورد' });
      if (to === 'approved') { const b = await review.blockers(id); if (b) return res.status(409).json({ error: b, code: 'REVIEW_INCOMPLETE' }); }
      await setStatus(req, id, to, note); res.json({ ok: true, status: to });
    });
  }

  return { review, gate, mount, setStatus, serviceIds, cleanPerms, present, STATUSES, MOVES, PERMS };
};
