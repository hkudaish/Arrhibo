-- Second factor for staff, change requests after confirmation, quality checklists with vendor scorecards, and the compliance registers.

-- ============================================================ MFA (authenticator app, TOTP)
ALTER TABLE sessions ADD COLUMN mfa_at TIMESTAMPTZ;               -- when this session last proved the second factor
CREATE TABLE admin_mfa(
  admin_id INTEGER PRIMARY KEY REFERENCES admins(id) ON DELETE CASCADE,
  secret TEXT NOT NULL,                                           -- encrypted with APP_SECRET (secretbox)
  enabled_at TIMESTAMPTZ,                                         -- NULL while enrolment is not confirmed
  last_step BIGINT NOT NULL DEFAULT 0,                            -- the last 30-second step accepted: a code can never be used twice
  failed INTEGER NOT NULL DEFAULT 0, locked_until TIMESTAMPTZ,
  recovery JSONB NOT NULL DEFAULT '[]'::jsonb,                    -- sha-256 of the unused recovery codes
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================ change requests after the order is confirmed
CREATE TABLE change_requests(
  id SERIAL PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id),
  item_id INTEGER REFERENCES case_items(id),
  kind TEXT NOT NULL CHECK (kind IN ('reschedule','modify','add_service','remove_service')),
  description TEXT NOT NULL,
  params JSONB NOT NULL DEFAULT '{}'::jsonb,                      -- reschedule: {date}; add_service: {title, providerId, offerId, date}
  requested_by TEXT NOT NULL, requested_side TEXT NOT NULL CHECK (requested_side IN ('customer','staff')),
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','quoted','applied','declined','rejected','withdrawn')),
  quoted_amount_halalas BIGINT CHECK (quoted_amount_halalas IS NULL OR quoted_amount_halalas >= 0),   -- add_service only: the price of the new service
  quote_note TEXT, quoted_by TEXT, quoted_at TIMESTAMPTZ,
  decided_by TEXT, decided_at TIMESTAMPTZ, decision_note TEXT,
  applied_item_id INTEGER, applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX change_requests_case ON change_requests(case_id);
CREATE INDEX change_requests_open ON change_requests(status) WHERE status IN ('requested','quoted');
CREATE FUNCTION change_requests_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'change requests are never deleted'; END IF;
  IF (NEW.id, NEW.case_id, NEW.item_id, NEW.kind, NEW.description, NEW.params, NEW.requested_by, NEW.requested_side, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.case_id, OLD.item_id, OLD.kind, OLD.description, OLD.params, OLD.requested_by, OLD.requested_side, OLD.created_at) THEN
    RAISE EXCEPTION 'what was asked for cannot be edited';
  END IF;
  IF OLD.status IN ('applied','declined','rejected','withdrawn') THEN RAISE EXCEPTION 'a % change request is final', OLD.status; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER change_requests_frozen BEFORE UPDATE OR DELETE ON change_requests FOR EACH ROW EXECUTE FUNCTION change_requests_guard();

-- ============================================================ quality checklists and checks
CREATE TABLE quality_templates(
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,                                                  -- vendor category slug; NULL = any category
  items JSONB NOT NULL,                                           -- [{key, label, critical}]
  active BOOLEAN NOT NULL DEFAULT true,
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE FUNCTION quality_templates_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'checklists are never deleted; switch them off'; END IF;
  IF (NEW.id, NEW.name, NEW.category, NEW.items, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.name, OLD.category, OLD.items, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a checklist cannot be edited; add a new one';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER quality_templates_frozen BEFORE UPDATE OR DELETE ON quality_templates FOR EACH ROW EXECUTE FUNCTION quality_templates_guard();

CREATE TABLE item_quality_checks(
  id SERIAL PRIMARY KEY,
  case_item_id INTEGER NOT NULL REFERENCES case_items(id),
  template_id INTEGER NOT NULL REFERENCES quality_templates(id),
  template_name TEXT NOT NULL,
  results JSONB NOT NULL,                                         -- [{key, label, critical, ok, note}]
  score_pct INTEGER NOT NULL CHECK (score_pct BETWEEN 0 AND 100),
  passed BOOLEAN NOT NULL,
  notes TEXT,
  checked_by TEXT NOT NULL, checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX item_quality_checks_item ON item_quality_checks(case_item_id, id DESC);
CREATE TRIGGER item_quality_checks_immutable BEFORE UPDATE OR DELETE ON item_quality_checks FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ============================================================ compliance registers
CREATE TABLE compliance_items(
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  area TEXT NOT NULL,
  title TEXT NOT NULL,
  requirement TEXT NOT NULL,
  owner TEXT,
  status TEXT NOT NULL DEFAULT 'gap' CHECK (status IN ('compliant','partial','gap','na')),
  evidence TEXT,
  review_every_days INTEGER NOT NULL DEFAULT 180 CHECK (review_every_days BETWEEN 7 AND 730),
  last_reviewed_at TIMESTAMPTZ, last_reviewed_by TEXT,
  next_review_on DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE compliance_reviews(
  id SERIAL PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES compliance_items(id),
  status TEXT NOT NULL, evidence TEXT, note TEXT,
  reviewed_by TEXT NOT NULL, reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX compliance_reviews_item ON compliance_reviews(item_id, id DESC);
CREATE TRIGGER compliance_reviews_immutable BEFORE UPDATE OR DELETE ON compliance_reviews FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE data_processing(
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  activity TEXT NOT NULL, data_categories TEXT NOT NULL, purpose TEXT NOT NULL, legal_basis TEXT NOT NULL,
  retention TEXT NOT NULL, recipients TEXT, safeguards TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Initial content: a self-assessment written from what the system does today. It is NOT a legal opinion; the person responsible for
-- compliance confirms or corrects every row (each confirmation is kept in compliance_reviews).
INSERT INTO compliance_items(code, area, title, requirement, owner, status, evidence) VALUES
 ('PDPL-1','حماية البيانات الشخصية','سياسة خصوصية معلنة','نشر سياسة خصوصية تبيّن البيانات المجمّعة والغرض والمدة وحقوق الأفراد وجهة التواصل','مسؤول الامتثال','partial','السياسة منشورة وقابلة للتعديل من الإعدادات؛ بانتظار مراجعة قانونية'),
 ('PDPL-2','حماية البيانات الشخصية','موافقة صريحة على الرسائل التسويقية','أخذ موافقة مستقلة قبل الرسائل التسويقية مع حفظ تاريخها ونسخة الشروط','مسؤول الامتثال','compliant','خانة موافقة مستقلة عند التسجيل، ويُحفظ التاريخ والنسخة'),
 ('PDPL-3','حماية البيانات الشخصية','طلبات أصحاب البيانات (الاطلاع، التصحيح، الحذف)','مسار موثق للرد على طلبات الأفراد خلال المدة النظامية','مسؤول الامتثال','gap','لا يوجد مسار موثق بعد'),
 ('PDPL-4','حماية البيانات الشخصية','الإبلاغ عن تسرب البيانات','إجراء مكتوب لاكتشاف التسرب وإبلاغ الجهة المختصة والمتضررين خلال المدة النظامية','مسؤول الأمن','gap','لا يوجد إجراء مكتوب بعد'),
 ('PDPL-5','حماية البيانات الشخصية','مدد الاحتفاظ بالبيانات','تحديد مدة الاحتفاظ لكل نشاط معالجة وحذف ما انتهت مدته','مسؤول الامتثال','partial','سجل المعالجة يسجّل المدد، وبعضها ما زال «يُحدَّد»'),
 ('PDPL-6','حماية البيانات الشخصية','المعالجون ومواقع المعالجة','معرفة مزودي الخدمة الذين يعالجون البيانات ومواقعهم وضوابط النقل خارج المملكة','مسؤول الامتثال','gap','لم تُراجع مواقع مزودي الرسائل والاستضافة'),
 ('ECOM-1','التجارة الإلكترونية','هوية المتجر ظاهرة','إظهار الاسم النظامي والسجل التجاري والعنوان ووسائل التواصل للمستهلك','مسؤول الامتثال','partial','بيانات المنشأة تُسجَّل في الإعدادات وتظهر في الفواتير والعقود؛ نشرها في الموقع بانتظار القرار'),
 ('ECOM-2','التجارة الإلكترونية','سياسة إلغاء واسترجاع معلنة','إعلان سياسة الإلغاء والاسترجاع قبل إتمام الطلب وتطبيقها كما أُعلنت','مسؤول الامتثال','partial','محرك السياسة يطبّقها وتُنسخ على كل بند؛ أرقام الشرائح تحتاج اعتماداً'),
 ('ECOM-3','التجارة الإلكترونية','فاتورة للمستهلك','إصدار فاتورة للمستهلك عن الخدمات التي تحصّلها المنصة','المالية','partial','فواتير داخلية مرقّمة؛ لا ربط بالفوترة الإلكترونية'),
 ('TAX-1','الضريبة','الفوترة الإلكترونية','الالتزام بمتطلبات هيئة الزكاة والضريبة والجمارك للفوترة الإلكترونية إن انطبقت','المالية','gap','لم يُنفَّذ الربط'),
 ('TAX-2','الضريبة','معالجة الضريبة على العمولات','تحديد انطباق ضريبة القيمة المضافة على العمولات وكيفية إظهارها','المالية','gap','قرار المحاسب مطلوب؛ النظام لا يضيف ضريبة قبل تحديد النسبة'),
 ('PAY-1','المدفوعات','عدم تخزين بيانات البطاقات','معالجة البطاقات عبر بوابة دفع مرخصة دون حفظ بيانات البطاقة لدى المنصة','مسؤول الأمن','compliant','البطاقة تُدخل في صفحة البوابة، ويُحفظ مرجع العملية والمبلغ فقط'),
 ('VEN-1','الموردون','التحقق من الموردين','التحقق من هوية المورد وسجله وتراخيصه قبل الاعتماد','العمليات','partial','وثائق الموردين تُرفع وتُراجع يدوياً، والاعتماد قرار الإدارة'),
 ('VEN-2','الموردون','اتفاقية المورد','موافقة المورد على شروط الشراكة مع حفظ النسخة والتاريخ','العمليات','compliant','موافقة عند التسجيل مع النسخة والتاريخ'),
 ('SEC-1','الأمن','مصادقة ثنائية للأدوار المالية','طلب عامل ثانٍ قبل العمليات المالية والإدارية الحساسة','مسؤول الأمن','partial','مبنية عبر تطبيق المصادقة؛ تُلزَم بعد أن يفعّلها كل من يملك صلاحية حساسة'),
 ('SEC-2','الأمن','سجل تدقيق','حفظ سجل لما يفعله الموظفون في الإعدادات والأموال','مسؤول الأمن','compliant','سجل التدقيق يحفظ التغييرات الإدارية ومحاولات الرفض'),
 ('SEC-3','الأمن','نسخ احتياطي واختبار الاستعادة','نسخ احتياطي منتظم مع اختبار الاستعادة دورياً','مسؤول الأمن','gap','لم يُتحقق من جدولة النسخ ولا من تجربة الاستعادة'),
 ('SEC-4','الأمن','فحص أمني دوري','مراجعة أمنية دورية ومعالجة نتائجها','مسؤول الأمن','partial','تقرير الأمن 2026-11 وإصلاح نتائجه؛ لا جدول دوري بعد');

INSERT INTO data_processing(code, activity, data_categories, purpose, legal_basis, retention, recipients, safeguards) VALUES
 ('DP-1','حسابات المستخدمين','الاسم، رقم الجوال، البريد','تسجيل الدخول والتواصل بشأن الطلبات','تنفيذ العقد','مدة بقاء الحساب ثم (تُحدَّد)','مزودو إرسال الرموز والرسائل','رمز تحقق، جلسات مشفّرة الرمز، صلاحيات حسب الدور'),
 ('DP-2','الطلبات والعقود والفواتير','بيانات الطلب والخدمات والمبالغ والعقد','تنفيذ الطلب والمحاسبة والالتزام النظامي','تنفيذ العقد والتزام نظامي','مدة حفظ السجلات المالية النظامية (تُحدَّد مع المحاسب)','المورد المنفِّذ للخدمة','سجلات ثابتة، سجل تدقيق'),
 ('DP-3','الرسائل (واتساب، رسائل نصية، بريد)','الاسم، الرقم، نص الرسالة','إشعارات الطلب، وتسويق لمن وافق','تنفيذ العقد للإشعارات، وموافقة للتسويق','(تُحدَّد)','مزودو الإرسال','موافقة مستقلة للتسويق، إمكانية الإلغاء'),
 ('DP-4','المدفوعات','مرجع العملية والمبلغ والحالة (لا بيانات بطاقة)','تحصيل قيمة الطلبات ومطابقتها','تنفيذ العقد','مدة حفظ السجلات المالية النظامية (تُحدَّد مع المحاسب)','بوابة الدفع','البطاقة لا تمر على الخادم، تحقق من المزود قبل تأكيد الدفع'),
 ('DP-5','قوائم ضيوف الدعوات','أسماء الضيوف وأرقامهم','إرسال الدعوات ومتابعة الردود','تفويض العميل صاحب المناسبة','حتى انتهاء المناسبة ثم (تُحدَّد)','مزودو الإرسال','الوصول لصاحب المناسبة فقط'),
 ('DP-6','سجلات الأمن والتدقيق','عنوان IP، المتصفح، إجراءات الموظفين','حماية الحسابات ومتابعة التغييرات','مصلحة مشروعة','(تُحدَّد)','فريق الأمن','وصول محدود بصلاحية'),
 ('DP-7','ملفات الموردين','بيانات النشاط ووثائقه وبيانات التواصل','اعتماد المورد وإدارة الشراكة','تنفيذ العقد','مدة الشراكة ثم (تُحدَّد)','فريق العمليات','رفع مقيّد، مراجعة يدوية');
