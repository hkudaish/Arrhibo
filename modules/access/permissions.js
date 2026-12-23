'use strict';
// Permission catalogue and the server-side route policy. Roles live in the database (table `roles`), so new roles need no code;
// a new PERMISSION is added here together with the route rule that checks it.

// [key, group, label]
const CATALOG = [
  ['overview.view', 'عام', 'نظرة عامة والأرقام الإجمالية'],
  ['insights.view', 'عام', 'المؤشرات والتنبيهات وصحة النظام'],
  ['cases.view', 'المناسبات والعمليات', 'عرض المناسبات المسندة إليه'],
  ['cases.view_all', 'المناسبات والعمليات', 'عرض جميع المناسبات'],
  ['cases.update', 'المناسبات والعمليات', 'متابعة التنفيذ: المراحل والمواعيد والمهام والملاحظات'],
  ['cases.create', 'المناسبات والعمليات', 'إنشاء طلب جديد'],
  ['cases.assign', 'المناسبات والعمليات', 'إسناد المنسقين والموردين والمسؤولين'],
  ['cases.cancel', 'المناسبات والعمليات', 'إلغاء الطلبات والبنود'],
  ['cases.finance', 'المناسبات والعمليات', 'الدفعات وإضافة البنود المسعّرة وتجاوز شرط الدفع'],
  ['cases.configure', 'المناسبات والعمليات', 'قواعد إشعارات العمليات'],
  ['orders.view', 'الطلبات', 'عرض طلبات الدعوات والحجوزات وسجل البوابات'],
  ['orders.manage', 'الطلبات', 'تعديل الطلبات واعتمادها وحذفها'],
  ['orders.impersonate', 'الطلبات', 'الدخول كعميل للمساندة'],
  ['catalog.view', 'الخدمات', 'عرض الخدمات والعروض والباقات'],
  ['catalog.manage', 'الخدمات', 'إدارة الخدمات والعروض والباقات ونماذج البطاقات'],
  ['customers.view', 'العملاء', 'عرض العملاء المسجلين وبياناتهم'],
  ['customers.message', 'العملاء', 'إرسال الرسائل الترويجية للعملاء'],
  ['media.view', 'الوسائط', 'عرض وسائط الخدمات والموردين'],
  ['media.manage', 'الوسائط', 'رفع الوسائط ومراجعتها واعتمادها وإخفاؤها وحذفها'],
  ['vendors.view', 'الموردون', 'عرض الموردين ومستنداتهم'],
  ['vendors.manage', 'الموردون', 'إضافة الموردين وتعديلهم وإيقافهم'],
  ['vendors.review_documents', 'الموردون', 'مراجعة وثائق المورد (المرحلة الأولى من الاعتماد)'],
  ['vendors.review_legal', 'الموردون', 'المراجعة القانونية للمورد (المرحلة الثانية)'],
  ['vendors.review_technical', 'الموردون', 'المراجعة الفنية للمورد (المرحلة الثالثة)'],
  ['violations.manage', 'الموردون', 'البت في مخالفات الموردين ومراجعة الرسائل المرصودة'],
  ['einvoice.manage', 'المالية', 'إعداد الفوترة الإلكترونية ومتابعة الإرسال'],
  ['alternates.manage', 'المناسبات والعمليات', 'خطط الطوارئ واختيار الموردين البدلاء'],
  ['vendors.approve', 'الموردون', 'مراجعة طلبات التسجيل واعتمادها أو رفضها'],
  ['design.queue', 'التصاميم', 'العمل على طابور التصاميم'],
  ['design.manage', 'التصاميم', 'القوالب وتعيين المصممين وإلغاء الاعتماد'],
  ['distribution.manage', 'الإرسال', 'تفويضات الإرسال ومزوّدوه'],
  ['growth.manage', 'التسويق والمحتوى', 'المسوّقون والإحالة'],
  ['content.manage', 'التسويق والمحتوى', 'المقالات والآراء والشعارات'],
  ['messages.manage', 'التسويق والمحتوى', 'رسائل «اتصل بنا»'],
  ['settings.manage', 'الإعدادات التقنية', 'إعدادات النظام والأسعار والبيانات التجريبية'],
  ['payments.manage', 'الإعدادات التقنية', 'بوابات الدفع'],
  ['whatsapp.manage', 'الإعدادات التقنية', 'إعدادات واتساب'],
  ['legal.review', 'الإعدادات التقنية', 'مراجعة مسودات الشروط والسياسات واعتمادها أو رفضها (من غير كاتبها)'],
  ['legal.manage', 'الإعدادات التقنية', 'تعديل الشروط والسياسات المنشورة'],
  ['refunds.manage', 'المالية', 'احتساب الاسترجاع وتعويض الإلغاء وعرضها وإلغاؤها'],
  ['refunds.approve', 'المالية', 'اعتماد الاسترجاع وتنفيذه (من غير من احتسبه)'],
  ['disputes.manage', 'المناسبات والعمليات', 'مركز النزاعات: متابعة الشكاوى وإصدار القرار'],
  ['changes.manage', 'المناسبات والعمليات', 'طلبات تغيير الطلبات بعد التأكيد: التسعير والتنفيذ والرفض'],
  ['quality.manage', 'المناسبات والعمليات', 'قوائم الجودة وتسجيل الفحوص وتقييم الموردين'],
  ['compliance.manage', 'الإعدادات التقنية', 'سجل الامتثال النظامي وسجل معالجة البيانات'],
  ['mfa.manage', 'الإعدادات التقنية', 'المصادقة الثنائية: الإلزام وإعادة ضبط الحسابات'],
  ['reports.view', 'المالية', 'دفتر القيود والتقارير المالية والتشغيلية'],
  ['invoices.manage', 'المالية', 'إصدار الفواتير والإشعارات الدائنة وعرضها'],
  ['settlements.manage', 'المالية', 'إنشاء تسويات الموردين وإلغاؤها وعرضها'],
  ['settlements.approve', 'المالية', 'اعتماد تسويات الموردين وتسجيل دفعها (من غير منشئ التسوية)'],
  ['commissions.manage', 'الإعدادات التقنية', 'العمولات وجهة تحصيل المدفوعات'],
  ['users.view', 'المستخدمون', 'عرض المستخدمين والأدوار'],
  ['users.manage', 'المستخدمون', 'إضافة المستخدمين الأدنى مستوى وتعديلهم وتعطيلهم'],
  ['roles.manage', 'المستخدمون', 'إنشاء الأدوار وتحديد صلاحياتها'],
  ['audit.view', 'المستخدمون', 'السجل الرقابي'],
];
const KEYS = CATALOG.map(c => c[0]);
const SYSTEM_ADMIN = 'admin', SUPERVISOR_LEVEL = 80;
// Sensitive: never part of a wildcard role, and only a system administrator may grant them (to a role or a person, explicitly). Sign-in codes travel through WhatsApp, so
// whoever configures it could read another account's code. The terms and policies bind the business.
const SYSTEM_ONLY = ['whatsapp.manage', 'legal.manage', 'commissions.manage', 'mfa.manage'];

// role permissions + personal grants - personal denies. A system administrator always has everything.
function effective(role, rolePerms, grants = [], denies = []) {
  if (role === SYSTEM_ADMIN) return new Set(KEYS);
  const set = new Set((rolePerms || []).includes('*') ? KEYS.filter(k => !SYSTEM_ONLY.includes(k)) : []);
  for (const p of [...(rolePerms || []), ...(grants || [])]) if (KEYS.includes(p)) set.add(p);
  for (const p of denies || []) set.delete(p);
  return set;
}

// ---------- route policy for /api/admin/*  (first match wins; value = permission, or a list meaning "any of")
const R = 'GET', W = 'POST|PUT|PATCH|DELETE';
const RULES = [
  [R, /^admins|^roles|^users|^permissions/, 'users.view'],
  [W, /^roles/, 'roles.manage'],
  [W, /^admins|^users/, 'users.manage'],
  [R, /^coordinators/, 'cases.assign'], [W, /^coordinators/, 'cases.assign'],
  [R, /^audit$/, ['audit.view', 'catalog.view']],
  [R, /^overview$/, 'overview.view'],
  [R, /^(insights|ops\/)/, 'insights.view'], [W, /^ops\//, 'settings.manage'],
  [R, /^cases\/rules$/, 'cases.configure'], [W, /^cases\/rules$/, 'cases.configure'],
  [R, /^cases/, ['cases.view', 'cases.view_all']],
  [W, /^cases$/, 'cases.create'],
  [W, /^cases\/[^/]+\/(move|note|hold)$/, 'cases.update'],
  [W, /^cases\/[^/]+\/cancel$/, 'cases.cancel'],
  [W, /^cases\/[^/]+\/(assign|coordinator)$/, 'cases.assign'],
  [W, /^cases\/[^/]+\/(items|payment)$|^case-payments\//, 'cases.finance'],
  [W, /^case-items\/[^/]+\/reassign$/, 'cases.assign'],
  [W, /^case-items\/[^/]+\/(move|reschedule)$|^case-tasks/, 'cases.update'],
  [W, /^orders\/[^/]+\/login-as$/, 'orders.impersonate'],
  [R, /^(orders|scans|bookings)/, 'orders.view'], [W, /^(orders|bookings)/, 'orders.manage'],
  [R, /^gateway$/, 'payments.manage'], [W, /^gateway$/, 'payments.manage'],
  [R, /^whatsapp/, 'whatsapp.manage'], [W, /^whatsapp/, 'whatsapp.manage'],
  [W, /^legal-drafts\/[^/]+\/review$/, 'legal.review'], [R, /^legal-drafts/, ['legal.manage', 'legal.review']], [W, /^legal-drafts/, 'legal.manage'],
  [R, /^legal/, 'legal.manage'], [W, /^legal/, 'legal.manage'],
  [R, /^vendor-reviews/, ['vendors.view', 'vendors.approve', 'vendors.review_documents', 'vendors.review_legal', 'vendors.review_technical']],
  [W, /^vendor-reviews\/config$/, 'vendors.manage'], [W, /^vendor-reviews\/[^/]+\/documents$/, 'vendors.review_documents'], [W, /^vendor-reviews\/[^/]+\/legal$/, 'vendors.review_legal'], [W, /^vendor-reviews\/[^/]+\/technical$/, 'vendors.review_technical'],
  [R, /^(violations|messages)/, 'violations.manage'], [W, /^(violations|messages)/, 'violations.manage'],
  [R, /^einvoice/, 'einvoice.manage'], [W, /^einvoice/, 'einvoice.manage'],
  [R, /^alternates/, ['alternates.manage', 'cases.assign']], [W, /^alternates/, ['alternates.manage', 'cases.assign']],
  [R, /^settlements/, ['settlements.manage', 'settlements.approve']], [W, /^settlements\/[^/]+\/(approve|pay)$/, 'settlements.approve'], [W, /^settlements/, 'settlements.manage'],
  [R, /^refunds/, ['refunds.manage', 'refunds.approve']], [W, /^refunds\/[^/]+\/(approve|execute|reject)$/, 'refunds.approve'], [W, /^refunds/, 'refunds.manage'],
  [R, /^disputes/, 'disputes.manage'], [W, /^disputes/, 'disputes.manage'],
  [R, /^finance/, 'reports.view'], [R, /^invoices/, ['invoices.manage', 'reports.view']], [W, /^invoices/, 'invoices.manage'],
  [R, /^case-contracts/, ['cases.view', 'cases.view_all']], [W, /^case-contracts/, 'cases.update'],
  [R, /^mfa/, 'mfa.manage'], [W, /^mfa/, 'mfa.manage'],
  [R, /^change-requests/, ['changes.manage', 'cases.view', 'cases.view_all']], [W, /^change-requests/, 'changes.manage'],
  [R, /^quality/, ['quality.manage', 'catalog.view']], [W, /^quality/, 'quality.manage'],
  [R, /^compliance/, 'compliance.manage'], [W, /^compliance/, 'compliance.manage'],
  [R, /^fees/, 'commissions.manage'], [W, /^fees/, 'commissions.manage'],
  [R, /^settings$/, ['settings.manage', 'growth.manage', 'distribution.manage', 'design.manage', 'catalog.view']], [W, /^settings$/, 'settings.manage'],
  [R, /^demo$/, 'settings.manage'], [W, /^demo$/, 'settings.manage'],
  [R, /^affiliates/, 'growth.manage'], [W, /^affiliates/, 'growth.manage'],
  [R, /^(articles|site-items)/, 'content.manage'], [W, /^(articles|site-items)/, 'content.manage'],
  [R, /^contact/, 'messages.manage'], [W, /^contact/, 'messages.manage'],
  [R, /^invitation-templates/, 'design.manage'], [W, /^invitation-templates/, 'design.manage'],
  [R, /^(distributions|dispatch\/)/, 'distribution.manage'], [W, /^dispatch\//, 'distribution.manage'],
  [R, /^customers\/campaigns/, 'customers.message'], [R, /^customers/, 'customers.view'], [W, /^customers/, 'customers.message'],
  [R, /^media\/limits$/, ['media.view', 'settings.manage']], [W, /^media\/limits$/, 'settings.manage'],
  [R, /^media/, 'media.view'], [W, /^media/, 'media.manage'],
  [W, /^vendors\/[^/]+\/(approve|status)$/, 'vendors.approve'],
  [R, /^(vendors|vendor-documents)/, 'vendors.view'], [W, /^(vendors|vendor-documents)/, 'vendors.manage'],
  [R, /^vendor-categories/, ['vendors.view', 'catalog.view']], [W, /^vendor-categories/, 'catalog.manage'],
  [R, /^providers/, ['catalog.view', 'cases.assign', 'cases.finance']],
  [R, /^(services|offers|packages|card-models|price-changes|price-log)/, 'catalog.view'], [W, /^(services|offers|packages|card-models|providers|price-changes)/, 'catalog.manage'],
];

// The permission(s) a route needs, or null when nobody listed it (used to tell sensitive actions apart).
function needs(method, path) {
  let p = path; try { p = decodeURIComponent(path); } catch { /* keep as sent */ }
  const rel = p.toLowerCase().replace(/^\/api\/admin\//, '').replace(/\/+$/, ''), m = method === 'HEAD' ? 'GET' : method;
  const rule = RULES.find(([verbs, re]) => verbs.split('|').includes(m) && re.test(rel));
  return rule ? [].concat(rule[2]) : null;
}

// May this account call METHOD /api/admin/<path>? A route nobody listed stays closed to everyone below supervisor level.
function allows(account, method, path) {
  // match what Express matches: it ignores case and decodes %xx in parameters
  let p = path; try { p = decodeURIComponent(path); } catch { /* keep as sent */ }
  const rel = p.toLowerCase().replace(/^\/api\/admin\//, '').replace(/\/+$/, ''), m = method === 'HEAD' ? 'GET' : method;
  const rule = RULES.find(([verbs, re]) => verbs.split('|').includes(m) && re.test(rel));
  if (!rule) return account.level >= SUPERVISOR_LEVEL;
  return [].concat(rule[2]).some(p => account.perms.has(p));
}

module.exports = { CATALOG, KEYS, SYSTEM_ADMIN, SYSTEM_ONLY, SUPERVISOR_LEVEL, effective, allows, needs };
