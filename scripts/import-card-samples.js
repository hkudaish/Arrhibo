'use strict';
// Adds the platform's wedding-card sample designs (assets/card-samples, personal details already blurred) as HIDDEN card
// models: status "pending" with a placeholder price. The admin sets each price and approves it. Safe to run again.
//   node scripts/import-card-samples.js          (needs DATABASE_URL / NETLIFY_DB_URL)
const fs = require('node:fs'), path = require('node:path');
const db = require('../db');
const { PLACEHOLDER } = require('../modules/card-models');

// [file number, title, description, format]
const SAMPLES = [
  [12, 'ورود بيضاء وأوراق خضراء', 'تصميم طولي بإطار ورود بيضاء وأوراق خضراء على خلفية ورقية.', 'digital'],
  [14, 'دائرية بأوراق الجنكة العنابية', 'بطاقة دائرية بأوراق جنكة بدرجات العنابي والوردي على أبيض.', 'printed'],
  [15, 'طقم عاجي بزخرفة الورد الرمادية', 'طقم كامل: بطاقة وظرف وغلاف وبطاقة دخول، بزخارف ورد هندسية.', 'printed'],
  [16, 'طقم وردي بالقوس الأبيض', 'طقم وردي هادئ بقوس أبيض ومساحة خضراء، مع ظرف وبطاقة دخول.', 'printed'],
  [17, 'قوس أبيض بزهور ناعمة', 'تصميم طولي بإطار مقوّس وزهور بألوان هادئة.', 'digital'],
  [18, 'طقم القوس بالنقش الإسلامي والزهور', 'طقم مقوّس بنقش هندسي إسلامي وزهور وردية، مع ظرف وبطاقة دخول.', 'printed'],
  [19, 'طقم الرخام الأبيض والذهبي', 'طقم بملمس الرخام الأبيض بعروق ذهبية.', 'printed'],
  [21, 'طقم عنابي وردي بأوراق الخيزران', 'طقم بلون وردي غامق ونقوش خيزران وزخرفة عقود متدلية.', 'printed'],
  [22, 'طقم أخضر بالزهور البرية', 'طقم أخضر مريمي برسوم زهور برية، مع بطاقة دخول وبطاقة موقع.', 'printed'],
  [23, 'طقم كريمي بالزهور البرية', 'طقم كريمي برسوم زهور برية، مع بطاقة دخول وبطاقة موقع.', 'printed'],
  [24, 'طقم وردي بالأبواب والقوس العاجي', 'طقم وردي بغلاف على شكل أبواب وقوس عاجي.', 'printed'],
  [25, 'طقم القوس البيج بالنجوم', 'طقم مقوّس بلون بيج دافئ ونجوم متدلية.', 'printed'],
  [26, 'بطاقة رمادية بزهرة الزنبق', 'بطاقة أفقية هادئة بخلفية زهرة الزنبق.', 'printed'],
  [27, 'طقم حديقة الورد على البيج', 'طقم بيج بحاشية ورود ملوّنة، مع ظرف وبطاقة دخول.', 'printed'],
  [28, 'طقم الرخام الزيتوني', 'طقم بملمس الرخام الزيتوني وخط أبيض.', 'printed'],
];

async function main() {
  await db.run(`INSERT INTO services(slug,category,name_ar,sort_order,is_active) SELECT c.slug,c.slug,c.label,c.sort_order,c.is_active FROM vendor_categories c WHERE c.slug='wedding-cards' AND NOT EXISTS (SELECT 1 FROM services s WHERE s.slug=c.slug)`);
  const service = await db.one("SELECT id FROM services WHERE slug='wedding-cards'");
  const platform = await db.one("SELECT id FROM providers WHERE kind='platform' ORDER BY id LIMIT 1");
  if (!service || !platform) throw new Error('wedding-cards service or platform provider is missing');
  let added = 0;
  for (const [n, title, description, format] of SAMPLES) {
    if (await db.one('SELECT 1 x FROM card_models WHERE provider_id=? AND service_id=? AND title=?', platform.id, service.id, title)) continue;
    const image = fs.readFileSync(path.join(__dirname, '..', 'assets', 'card-samples', `sample-${n}.jpg`));
    await db.run("INSERT INTO card_models(service_id,provider_id,title,description,format,tiers,status,image,mime,image_at) VALUES(?,?,?,?,?,?,'pending',?,'image/jpeg',now())",
      service.id, platform.id, title, description, format, JSON.stringify([{ from: 50, price: PLACEHOLDER }]), image);
    added++;
  }
  console.log(`card samples: added ${added}, already present ${SAMPLES.length - added}`);
}

main().then(() => db.close()).catch(e => { console.error(e.message); process.exit(1); });
