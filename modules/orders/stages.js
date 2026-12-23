'use strict';
// Lifecycle configuration: stage labels, SLA (hours), who owns the next action, progress weights, notification rules.
// Pure data - change a stage's SLA or wording here (or override the rules from the admin screen) without touching the engine.
//   owner:  team (operations) | customer | supplier | system | none

// ---- order (case) stages: baseline 01-14 plus the alternative paths
const ORDER = {
  INITIATED:          { n: 1,  label: 'بدء الطلب',                  sla: 4,    owner: 'team',     next: 'مراجعة الطلب الجديد وتأكيد استلامه', w: 4 },
  REQUIREMENTS:       { n: 2,  label: 'جمع المتطلبات',              sla: 24,   owner: 'team',     next: 'استكمال بيانات الطلب ومتطلباته', w: 8 },
  FEASIBILITY:        { n: 3,  label: 'التحقق من التوفر والجدوى',   sla: 12,   owner: 'team',     next: 'التحقق من توفر المورّد والموعد', w: 12 },
  QUOTED:             { n: 4,  label: 'التسعير وعرض السعر',         sla: 48,   owner: 'customer', next: 'مراجعة عرض السعر وتأكيده', w: 16 },
  CUSTOMER_CONFIRMED: { n: 5,  label: 'تأكيد العميل',               sla: 4,    owner: 'team',     next: 'ترتيب الدفع', w: 20 },
  PAYMENT_PENDING:    { n: 6,  label: 'بانتظار الدفع',              sla: 72,   owner: 'customer', next: 'إتمام الدفع', w: 24 },
  PAYMENT_FAILED:     { n: 6,  label: 'تعثّر الدفع',                sla: 24,   owner: 'customer', next: 'إعادة محاولة الدفع', w: 24, alt: true },
  ORDER_CONFIRMED:    { n: 7,  label: 'تأكيد الطلب',                sla: 4,    owner: 'team',     next: 'إسناد الطلب للموردين وجدولته', w: 30 },
  IN_FULFILMENT:      { n: 11, label: 'قيد التنفيذ',                sla: null, owner: 'supplier', next: 'متابعة تنفيذ بنود الطلب', w: 30 },
  SATISFACTION:       { n: 13, label: 'تقييم رضا العميل',           sla: 72,   owner: 'customer', next: 'تقييم الخدمة', w: 95 },
  CLOSED:             { n: 14, label: 'مكتمل ومغلق',                sla: null, owner: 'none',     next: '', w: 100, terminal: true },
  CANCELLED:          { n: 0,  label: 'ملغي',                       sla: 48,   owner: 'team',     next: 'تسوية المبالغ المستحقة للعميل إن وُجدت', w: 0, alt: true },
  REFUNDED:           { n: 0,  label: 'تم الاسترجاع',               sla: null, owner: 'none',     next: '', w: 0, alt: true, terminal: true },
  DISPUTED:           { n: 0,  label: 'نزاع',                       sla: 48,   owner: 'team',     next: 'معالجة النزاع مع العميل', w: 60, alt: true },
};

// ---- item (sub-workflow) stages: steps 08-12 of the baseline, per service and supplier
const ITEM = {
  PENDING:             { label: 'بانتظار تأكيد الطلب',        sla: null, owner: 'none',     next: '', w: 0 },
  ASSIGNED:            { label: 'أُسند للمورّد',              sla: 3,    owner: 'supplier', next: 'قبول الطلب وتأكيد الجدولة', w: 10 },
  ACKNOWLEDGED:        { label: 'أكّد المورّد',               sla: 24,   owner: 'supplier', next: 'بدء التحضير', w: 20 },
  IN_PRODUCTION:       { label: 'قيد التحضير',                sla: 72,   owner: 'supplier', next: 'تنفيذ الخدمة وتسليمها أو إرسالها للمراجعة', w: 45 },
  IN_REVIEW:           { label: 'بانتظار المراجعة والاعتماد', sla: 48,   owner: 'customer', next: 'مراجعة الناتج واعتماده', w: 65 },
  REVISION:            { label: 'قيد التعديل',                sla: 48,   owner: 'supplier', next: 'تنفيذ التعديلات المطلوبة', w: 50 },
  PARTIALLY_DELIVERED: { label: 'تسليم جزئي',                 sla: 48,   owner: 'supplier', next: 'استكمال التسليم', w: 70 },
  DELIVERED:           { label: 'تم التسليم',                 sla: 24,   owner: 'team',     next: 'فحص الجودة', w: 80 },
  QA_PASSED:           { label: 'اجتاز فحص الجودة',           sla: 48,   owner: 'customer', next: 'قبول الخدمة', w: 90 },
  ACCEPTED:            { label: 'مقبول',                      sla: null, owner: 'none',     next: '', w: 100, terminal: true },
  SUPPLIER_UNAVAILABLE:{ label: 'المورّد غير متاح',           sla: 12,   owner: 'team',     next: 'إعادة إسناد البند لمورّد آخر', w: 0, alt: true },
  CANCELLED:           { label: 'ملغي',                       sla: null, owner: 'none',     next: '', w: 0, terminal: true, alt: true },
};
// the forward ladder used when an item is synchronised with an external workflow (design approval, distribution)
const LADDER = ['PENDING', 'ASSIGNED', 'ACKNOWLEDGED', 'IN_PRODUCTION', 'IN_REVIEW', 'DELIVERED', 'QA_PASSED', 'ACCEPTED'];

// per-kind wording for who must act next (the invitation items are driven by the customer, not a supplier)
const ITEM_NEXT = {
  design: {
    ACKNOWLEDGED: ['customer', 'اختيار تصميم الدعوة وتعبئة بياناتها'], IN_PRODUCTION: ['customer', 'إكمال بيانات الدعوة وإرسالها للمراجعة'],
    IN_REVIEW: ['customer', 'مراجعة التصميم واعتماده'], REVISION: ['team', 'تنفيذ تعديلات العميل على التصميم'],
  },
  distribution: {
    ACKNOWLEDGED: ['customer', 'تجهيز قائمة الضيوف وتفويض إرسال الدعوات'], IN_PRODUCTION: ['system', 'إرسال الدعوات ومتابعة حالة التسليم'],
    DELIVERED: ['team', 'مراجعة نتائج الإرسال'], QA_PASSED: ['system', 'متابعة الردود والحضور حتى يوم المناسبة'],
  },
};

// ---- notifications: event -> audiences -> channels. Overridable from the admin screen (stored in gateway_config 'orders.rules').
const RULES = {
  created:              { customer: ['inapp'], admin: ['inapp'] },
  abandoned:            { customer: ['inapp', 'whatsapp', 'sms'] },
  price_changed:        { customer: ['inapp', 'whatsapp', 'sms'] },
  quote_ready:          { customer: ['inapp', 'whatsapp'] },
  payment_pending:      { customer: ['inapp', 'whatsapp'] },
  payment_failed:       { customer: ['inapp', 'whatsapp', 'sms'], admin: ['inapp'] },
  payment_received:     { customer: ['inapp', 'whatsapp'], admin: ['inapp'] },
  confirmed:            { customer: ['inapp', 'whatsapp'], admin: ['inapp'] },
  supplier_assigned:    { supplier: ['inapp', 'whatsapp'] },
  supplier_unavailable: { customer: ['inapp'], admin: ['inapp', 'sms'] },
  approval_pending:     { customer: ['inapp', 'whatsapp'] },
  deadline:             { admin: ['inapp'], supplier: ['inapp'] },
  overdue:              { admin: ['inapp'] },
  escalated:            { admin: ['inapp', 'sms'] },
  delivered:            { customer: ['inapp', 'whatsapp'] },
  satisfaction:         { customer: ['inapp', 'whatsapp'] },
  completed:            { customer: ['inapp'] },
  cancelled:            { customer: ['inapp'], admin: ['inapp'] },
  refunded:             { customer: ['inapp', 'sms'], admin: ['inapp'] },
  message_in:           { admin: ['inapp'] },
  rescheduled:          { customer: ['inapp', 'whatsapp'], supplier: ['inapp'] },
};
// which stage entry raises which notification
const ON_STAGE = { QUOTED: 'quote_ready', PAYMENT_PENDING: 'payment_pending', PAYMENT_FAILED: 'payment_failed', ORDER_CONFIRMED: 'confirmed', SATISFACTION: 'satisfaction', CLOSED: 'completed', CANCELLED: 'cancelled', REFUNDED: 'refunded' };
const TEXT = {
  created: 'تم استلام طلبك رقم {ref} وبدأنا متابعته.',
  abandoned: 'طلبك رقم {ref} لم يكتمل بعد، يمكنك إكماله متى شئت.',
  price_changed: 'تغيّر سعر «{title}» في سلتك من {was} إلى {now} ر.س. راجع السلة قبل إكمال الطلب.',
  quote_ready: 'عرض السعر للطلب {ref} جاهز للمراجعة والتأكيد.',
  payment_pending: 'طلبك {ref} بانتظار الدفع لتأكيده.',
  payment_failed: 'تعذّرت عملية الدفع للطلب {ref}، يمكنك إعادة المحاولة.',
  payment_received: 'استلمنا دفعتك للطلب {ref}. شكراً لك.',
  confirmed: 'تم تأكيد طلبك {ref} وبدأ التنفيذ.',
  supplier_assigned: 'بند جديد مسند إليك ضمن الطلب {ref}: {item}.',
  supplier_unavailable: 'المورّد غير متاح للبند «{item}» في الطلب {ref}، سنعيد إسناده.',
  approval_pending: 'الطلب {ref} بانتظار اعتمادك.',
  deadline: 'اقتربت مهلة المرحلة «{stage}» للطلب {ref}.',
  overdue: 'تأخّر الطلب {ref} في مرحلة «{stage}».',
  escalated: 'تصعيد: الطلب {ref} متأخر في مرحلة «{stage}» ولم يُعالج.',
  delivered: 'تم تسليم «{item}» ضمن الطلب {ref}.',
  satisfaction: 'كيف كانت تجربتك مع الطلب {ref}؟ قيّم الخدمة.',
  completed: 'اكتمل طلبك {ref}. شكراً لثقتك بنا.',
  cancelled: 'تم إلغاء الطلب {ref}.',
  refunded: 'تم استرجاع مبلغ الطلب {ref}.',
  message_in: 'رسالة واتساب جديدة من العميل على الطلب {ref}.',
  rescheduled: 'تمت إعادة جدولة «{item}» ضمن الطلب {ref}.',
};

// reminder cadence for requests the customer left half-way (hours since last activity)
const ABANDON_AT = [2, 24, 72], ABANDON_CANCEL_HOURS = 168;
const NOT_MOVING = ['INITIATED', 'REQUIREMENTS', 'FEASIBILITY', 'QUOTED', 'CUSTOMER_CONFIRMED'];

module.exports = { ORDER, ITEM, LADDER, ITEM_NEXT, RULES, ON_STAGE, TEXT, ABANDON_AT, ABANDON_CANCEL_HOURS, NOT_MOVING };
