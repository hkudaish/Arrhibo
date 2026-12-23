// Shared by the customer design page and the staff design queue: customer-friendly status names and the timeline.
window.APPROVAL = {
  label: { DRAFT: ['مسودة', ''], SUBMITTED_FOR_REVIEW: ['أُرسل للمراجعة', 'warn'], INTERNAL_REVIEW: ['قيد مراجعة فريق التصميم', 'warn'], INTERNAL_CHANGES_REQUESTED: ['فريق التصميم يعدّل التصميم', 'warn'],
    AWAITING_CUSTOMER_APPROVAL: ['بانتظار اعتماد العميل', 'warn'], CUSTOMER_CHANGES_REQUESTED: ['طُلبت تعديلات', 'no'], CUSTOMER_REJECTED: ['مرفوض', 'no'], CUSTOMER_APPROVED: ['معتمد', 'yes'], APPROVAL_REVOKED: ['أُلغي الاعتماد', 'no'] },
  what: { SUBMITTED_FOR_REVIEW: 'أُرسل للمراجعة', INTERNAL_REVIEW: 'بدأت المراجعة الداخلية', INTERNAL_CHANGES_REQUESTED: 'طلب فريق التصميم تعديلاً', DRAFT: 'عاد للتعديل', AWAITING_CUSTOMER_APPROVAL: 'أُرسل للعميل للاعتماد',
    CUSTOMER_APPROVED: 'اعتمده العميل', CUSTOMER_CHANGES_REQUESTED: 'طلب العميل تعديلات', CUSTOMER_REJECTED: 'رفضه العميل', APPROVAL_REVOKED: 'أُلغي الاعتماد',
    submit: 'ملاحظة: إرسال', assign: 'تعيين مصمم', revision: 'أُنشئت نسخة جديدة', sent_to_customer: '', approve: '', changes: '', reject: '', internal_changes: '', review_start: '', revoke: '' },
};
window.badgeOf = s => { const [t, c] = APPROVAL.label[s] || [s, '']; return `<span class="badge ${c}">${t}</span>`; };
const WHO = { customer: 'العميل', designer: 'المصمم', admin: 'الإدارة', system: 'النظام' };
window.timelineHtml = (history, fmtDate) => `<ol class="tl">${history.filter(x => x.kind === 'transition' || x.comment).map(x => {
  const who = WHO[String(x.actor).split(':')[0]] || x.actor, text = x.kind === 'transition' ? (APPROVAL.what[x.what] || x.what) : null;
  return `<li><b>${esc(text || who)}</b> <small>${esc(who)} · ${fmtDate(x.created_at)}</small>${x.comment ? `<p>${esc(x.comment)}</p>` : ''}</li>`; }).join('')}</ol>`;
window.fmtDate = v => v ? new Date(v).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }) : '';
// Card fields differ by occasion family: private & social vs events & conferences.
window.FIELDS_PRIVATE = [['title', 'اسم المناسبة', 'text'], ['host_names', 'أسماء أصحاب الدعوة', 'text'], ['intro', 'عبارة الافتتاح', 'text'], ['date_text', 'التاريخ', 'text'], ['time_text', 'الوقت', 'text'],
  ['venue', 'المكان', 'text'], ['map_url', 'رابط الموقع على الخريطة', 'url'], ['message', 'رسالة الترحيب', 'area'], ['dress_code', 'الزي المطلوب', 'text'], ['footer', 'عبارة الختام', 'text']];
window.FIELDS_EVENT = [['title', 'اسم الفعالية', 'text'], ['organizer', 'الجهة المنظمة', 'text'], ['subtitle', 'شعار الفعالية أو محورها', 'text'], ['intro', 'عبارة الافتتاح', 'text'], ['speakers', 'المتحدثون والضيوف الرئيسيون', 'area'],
  ['date_text', 'التاريخ', 'text'], ['time_text', 'وقت الفعالية (من – إلى)', 'text'], ['venue', 'المكان', 'text'], ['map_url', 'رابط الموقع على الخريطة', 'url'], ['agenda', 'برنامج مختصر (افصل البنود بفاصلة منقوطة ؛)', 'area'],
  ['dress_code', 'الزي المطلوب', 'text'], ['entry_note', 'ملاحظة الدخول', 'text'], ['contact', 'رقم التواصل للاستفسار', 'text'], ['footer', 'عبارة الختام', 'text']];
window.FIELDS = FIELDS_PRIVATE;
window.fieldsFor = occ => occ === 'event' ? FIELDS_EVENT : FIELDS_PRIVATE;
window.PALETTES = [['gold', 'ذهبي'], ['emerald', 'زمردي'], ['rose', 'وردي'], ['navy', 'كحلي'], ['ivory', 'عاجي'], ['plum', 'برقوقي'], ['burgundy', 'عنابي'], ['sage', 'أخضر مريمي'], ['charcoal', 'فحمي'], ['azure', 'أزرق'], ['teal', 'تركوازي'], ['copper', 'نحاسي'], ['slate', 'رمادي']];
