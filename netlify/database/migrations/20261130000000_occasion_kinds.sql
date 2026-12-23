-- Two occasion families: private & social (weddings, graduations...) and events & conferences.
-- events.kind picks the form and the template family; events.details holds the family-specific fields.
ALTER TABLE events ADD COLUMN kind TEXT NOT NULL DEFAULT 'private';          -- private | event
ALTER TABLE events ADD COLUMN subtype TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN details JSONB NOT NULL DEFAULT '{}';
ALTER TABLE invitation_templates ADD COLUMN occasion TEXT NOT NULL DEFAULT 'private';   -- private | event

INSERT INTO invitation_templates(slug,name,category,theme,occasion,defaults,sort_order) VALUES
 ('wedding-royal','زفاف ملكي','wedding','royal','private','{"palette":"burgundy","intro":"بكل الحب والسرور يتشرف أهل العروسين بدعوتكم لحضور حفل زفاف","footer":"بحضوركم تكتمل فرحتنا","show_bism":true}',7),
 ('wedding-arch','زفاف قوس الورد','wedding','arch','private','{"palette":"sage","intro":"يسعدنا دعوتكم لمشاركتنا أجمل لحظات العمر في حفل زفاف","footer":"نتشرف بحضوركم","show_bism":true}',8),
 ('wedding-minimal','زفاف بسيط','wedding','minimal','private','{"palette":"ivory","intro":"ندعوكم لحضور حفل زفاف","footer":"بحضوركم نكتمل","show_bism":false}',9),
 ('engagement-ornate','حفل خطوبة','wedding','ornate','private','{"palette":"rose","intro":"يتشرف أهل العروسين بدعوتكم لحضور حفل خطوبة","footer":"سعادتنا بحضوركم","show_bism":true}',10),
 ('graduation-modern','تخرج عصري','graduation','modern','private','{"palette":"navy","intro":"بكل فخر ندعوكم لحضور حفل تخرج","footer":"فرحتنا بكم أكبر","show_bism":false}',11),
 ('birthday','عيد ميلاد','general','festive','private','{"palette":"plum","intro":"يسعدنا دعوتكم لحضور حفل عيد ميلاد","footer":"ننتظركم لنحتفل معاً","show_bism":false}',12),
 ('newborn-arch','استقبال مولودة','newborn','arch','private','{"palette":"rose","intro":"بقلوب ممتلئة بالسعادة نستقبل قدوم مولودتنا ونتشرف بدعوتكم","footer":"بحضوركم ودعواتكم","show_bism":true}',13),
 ('family-gathering','تجمع عائلي','general','classic','private','{"palette":"emerald","intro":"يسرنا دعوتكم إلى لقاء عائلي","footer":"في انتظاركم","show_bism":true}',14),
 ('event-corporate','مؤتمر مؤسسي','conference','corporate','event','{"palette":"charcoal","intro":"يسرنا دعوتكم لحضور","footer":"نتطلع إلى مشاركتكم","show_bism":false}',20),
 ('event-summit','قمة وملتقى','conference','summit','event','{"palette":"azure","intro":"تتشرف الجهة المنظمة بدعوتكم لحضور","footer":"سجّل حضورك مسبقاً","show_bism":false}',21),
 ('event-tech','ملتقى تقني','conference','tech','event','{"palette":"teal","intro":"انضموا إلينا في","footer":"المقاعد محدودة","show_bism":false}',22),
 ('event-gala','حفل عشاء رسمي','gala','gala','event','{"palette":"navy","intro":"يتشرف مجلس الإدارة بدعوتكم إلى","footer":"الحضور بالدعوة الشخصية فقط","show_bism":false}',23),
 ('event-forum','منتدى وورشة عمل','workshop','forum','event','{"palette":"copper","intro":"ندعوكم للمشاركة في","footer":"نرحب بمشاركتكم","show_bism":false}',24),
 ('event-launch','إطلاق منتج أو مشروع','launch','tech','event','{"palette":"charcoal","intro":"كونوا أول من يشهد إطلاق","footer":"الدخول بالباركود الشخصي","show_bism":false}',25),
 ('event-exhibition','معرض','exhibition','forum','event','{"palette":"azure","intro":"يسرنا دعوتكم لزيارة","footer":"نسعد باستقبالكم","show_bism":false}',26),
 ('event-general','فعالية رسمية','general','corporate','event','{"palette":"slate","intro":"يسعدنا دعوتكم لحضور","footer":"نتشرف بحضوركم","show_bism":false}',27);
