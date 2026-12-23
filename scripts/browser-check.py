# Browser check of the Phase 3-6 screens (distribution, delivery, RSVP, reminders, analytics, dashboards, pass page, admin insights).
# Needs: pip install playwright, and a Chromium build (CHROMIUM_PATH, or `playwright install chromium`).
# Start an isolated server first (fresh DB, sandbox provider, a throw-away admin phone), then run this script:
#   DEV_DB_DIR=.dev-db-test PORT=3190 ADMIN_PHONES=0511111111 DISPATCH_SANDBOX=1 OTP_RESEND_SEC=1 OTP_IP_HOUR=1000 node scripts/dev.js
#   ADMIN_PHONE=0511111111 python scripts/browser-check.py          (optional: BASE, SHOTS, CHROMIUM_PATH)
# Exits 1 on any failed check, console error or page error. Screenshots are written to SHOTS.
import json, random, sys, time, os
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:3190')
OUT = os.environ.get('SHOTS', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.browser-shots')); os.makedirs(OUT, exist_ok=True)
ADMIN = os.environ['ADMIN_PHONE']
rnd = lambda: str(random.randint(10000000, 99999999))
DES = '052' + rnd()[:7]; CUS = '05' + rnd()
problems, log = [], []

def check(name, cond, extra=''):
    log.append(('PASS' if cond else 'FAIL', name, extra))
    if not cond: problems.append(name)

with sync_playwright() as p:
    br = p.chromium.launch(headless=True, **({'executable_path': os.environ['CHROMIUM_PATH']} if os.environ.get('CHROMIUM_PATH') else {}))
    def ctx():
        c = br.new_context(locale='ar-SA', viewport={'width': 1280, 'height': 900})
        return c
    def attach(page, tag):
        page.on('console', lambda m: problems.append(f'[{tag}] console.{m.type}: {m.text}') if m.type == 'error' else None)
        page.on('pageerror', lambda e: problems.append(f'[{tag}] pageerror: {e}'))
    def api(c, method, url, body=None):
        r = c.request.fetch(BASE + url, method=method, data=json.dumps(body) if body is not None else None, headers={'Content-Type': 'application/json'})
        try: j = r.json()
        except Exception: j = r.text()
        return r.status, j
    def sign_in(c, phone, purpose, **extra):
        s, j = api(c, 'POST', '/api/otp/request', {'phone': phone, 'purpose': purpose}); assert s == 200, j
        s, j = api(c, 'POST', '/api/otp/verify', {'phone': phone, 'purpose': purpose, 'code': j['devCode'], 'terms': True, **extra}); assert s == 200, j

    adm, des, cus = ctx(), ctx(), ctx()
    sign_in(adm, ADMIN, 'admin')
    s, j = api(adm, 'POST', '/api/admin/admins', {'phone': DES, 'name': 'مصمم', 'role': 'designer'}); assert s == 200, j
    sign_in(des, DES, 'admin'); sign_in(cus, CUS, 'host', name='عميل المتصفح')
    s, ev = api(cus, 'POST', '/api/events', {'title': 'حفل المتصفح', 'host_names': 'أحمد', 'date': '2027-05-01', 'venue': 'قاعة', 'map_url': 'https://maps.example/x', 'message': 'حياكم', 'plan': 'free', 'invites': 50, 'max_companions': 3}); assert s == 200, ev; ev = ev['id']
    s, tpls = api(cus, 'GET', '/api/invitation-templates'); s, inv = api(cus, 'POST', f'/api/events/{ev}/invitations', {'templateId': tpls[0]['id']}); v = inv['versionId']
    api(cus, 'POST', f'/api/invitation-versions/{v}/submit'); api(des, 'POST', f'/api/invitation-versions/{v}/review', {'action': 'start'}); api(des, 'POST', f'/api/invitation-versions/{v}/review', {'action': 'send'})
    s, d = api(cus, 'GET', f'/api/invitation-versions/{v}'); dh = d['version']['contentHash']; s, j = api(cus, 'POST', f'/api/invitation-versions/{v}/decision', {'decision': 'approve', 'shownHash': dh}); assert s == 200, j
    for i, n in enumerate(['سارة', 'خالد', 'منى', 'فهد']):
        s, j = api(cus, 'POST', f'/api/events/{ev}/guest-list/guests', {'name': n, 'phone': f'05770{random.randint(10,99)}{i}{random.randint(100,998)}', 'companions': 2}); assert s == 200, j
    s, gl = api(cus, 'GET', f'/api/events/{ev}/guest-list'); lh = gl['approval']['currentHash']; s, j = api(cus, 'POST', f'/api/events/{ev}/guest-list/approve', {'listHash': lh}); assert s == 200, j

    # --- distribution page in the browser
    page = cus.new_page(); attach(page, 'distribute')
    page.goto(f'{BASE}/distribute/{ev}'); page.wait_for_load_state('networkidle'); page.screenshot(path=f'{OUT}/1-distribute-before.png', full_page=True)
    check('distribute page renders review (no JS error yet)', page.locator('#app').inner_text().strip() != '')
    s, j = api(cus, 'POST', f'/api/events/{ev}/distribution/authorize', {'channels': ['whatsapp'], 'mode': 'now', 'listHash': lh, 'designHash': dh}); assert s == 200, j
    time.sleep(7)   # dev worker pump runs every 2s
    page.reload(); page.wait_for_load_state('networkidle'); page.wait_for_selector('#au table, #au .stats', timeout=15000)
    page.wait_for_selector('#rs .stats', timeout=15000); page.wait_for_selector('#dl', timeout=15000)
    check('delivery panel rendered', page.locator('#dl').inner_text().strip() != '')
    check('responses panel shows funnel tiles', page.locator('#rs .stat').count() >= 8, str(page.locator('#rs .stat').count()))
    check('automation panel has reminder button with 4 eligible', '(4)' in page.locator('#rm-go').inner_text(), page.locator('#rm-go').inner_text())
    check('analytics channel table present', page.locator('#au table').count() >= 1)
    # reminder rules: set automatic reminder hours + deadline via the form
    page.locator('#rs summary').click()
    page.fill('#s-rh', '12'); page.locator('#s-save').click(); page.wait_for_timeout(1500)
    s, st = api(cus, 'GET', f'/api/events/{ev}/rsvp-settings'); check('reminder hours saved from the form', st.get('rsvp_reminder_hours') == 12, str(st))
    # send a reminder (confirm dialog)
    page.once('dialog', lambda d: d.accept()); page.locator('#rm-go').click(); page.wait_for_timeout(6000)
    page.screenshot(path=f'{OUT}/2-distribute-after-reminder.png', full_page=True)
    s, pv = api(cus, 'GET', f'/api/events/{ev}/reminders'); check('reminder sent: nobody eligible right after', pv['eligible'] == 0 and len(pv['history']) == 1, json.dumps(pv, ensure_ascii=False)[:200])
    check('reminder button disabled afterwards', page.locator('#rm-go').is_disabled())

    # --- guest pass page: answer with companions
    s, rows = api(cus, 'GET', f'/api/events/{ev}/responses'); gi_id = rows['rows'][0]['id']
    import re
    # token via the manual links is not available for whatsapp; read it from the public scan link list of guests
    s, gs = api(cus, 'GET', f'/api/events/{ev}/guests'); tok = [g for g in gs['guests'] if g['name'] == rows['rows'][0]['name']][0]['token']
    gp = ctx().new_page(); attach(gp, 'pass')
    gp.goto(f'{BASE}/g/{tok}'); gp.wait_for_load_state('networkidle'); gp.screenshot(path=f'{OUT}/3-pass-before.png', full_page=True)
    check('pass page shows companions selector', gp.locator('#comp').count() == 1)
    gp.select_option('#comp', '2'); gp.locator('[data-r="yes"]').click(); gp.wait_for_timeout(1200)
    check('pass page shows confirmed state', 'مؤكد' in gp.locator('#app').inner_text())
    gp.screenshot(path=f'{OUT}/4-pass-after.png', full_page=True)
    s, r2 = api(cus, 'GET', f'/api/events/{ev}/responses'); check('RSVP stored with 2 companions', r2['funnel']['accepted'] == 1 and r2['funnel']['attending_people'] == 3, json.dumps(r2['funnel']))

    # --- customer dashboard
    page.goto(f'{BASE}/dashboard'); page.wait_for_load_state('networkidle'); page.wait_for_selector('#home', timeout=10000)
    page.screenshot(path=f'{OUT}/5-dashboard.png', full_page=True)
    txt = page.locator('#home').inner_text()
    check('dashboard summary table lists the event', 'حفل المتصفح' in txt and 'ملخص الدعوات' in txt)
    check('dashboard shows deadline/attention or notifications section', 'الإشعارات' in txt or 'يحتاج انتباهك' in txt, txt[:120])

    # --- admin insights tab
    ap = adm.new_page(); attach(ap, 'admin')
    ap.goto(f'{BASE}/admin#insights'); ap.wait_for_load_state('networkidle'); ap.wait_for_selector('#pane .stats', timeout=15000)
    ap.screenshot(path=f'{OUT}/6-admin-insights.png', full_page=True)
    at = ap.locator('#pane').inner_text()
    check('admin insights shows alerts panel and channel table', ('لا توجد تنبيهات' in at or 'تنبيهات تشغيلية' in at) and 'القنوات خلال 7 أيام' in at)
    check('admin insights lists whatsapp', 'واتساب' in at)

    # --- mobile viewport for the pass page
    mc = br.new_context(viewport={'width': 390, 'height': 800}, locale='ar-SA'); mp = mc.new_page(); attach(mp, 'mobile-pass')
    mp.goto(f'{BASE}/g/{tok}'); mp.wait_for_load_state('networkidle'); mp.screenshot(path=f'{OUT}/7-pass-mobile.png', full_page=True)
    ov = mp.evaluate('document.documentElement.scrollWidth > window.innerWidth + 2'); check('pass page has no horizontal overflow on mobile', not ov)
    br.close()

for r in log: print(*r)
print('PROBLEMS:', json.dumps(problems, ensure_ascii=False, indent=1) if problems else 'none')
sys.exit(1 if problems else 0)
