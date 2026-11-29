// Screenshots specific to the microservices version: system status + graceful degradation.
const { execSync } = require('child_process');
const path = require('path');
let pw; try { pw = require('playwright'); } catch (_) { pw = require('/opt/npm-tools/node_modules/playwright'); }
const BASE = process.argv[2] || 'http://localhost:3000';
const out = (n) => path.join(__dirname, '..', 'docs', 'screenshots', n);
(async () => {
  const b = await pw.chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
  const login = async (e, pwd) => { await p.goto(BASE + '/login'); await p.fill('[name=email]', e); await p.fill('[name=password]', pwd); await p.click('button[type=submit]'); };
  await login('admin@libratrack.edu', 'Admin@123');
  await p.goto(BASE + '/admin/system'); await p.screenshot({ path: out('ms-22-system-status.png'), fullPage: true });
  const cwd = path.join(__dirname, '..', 'microservices');
  execSync('docker compose stop loan-service', { cwd, stdio: 'ignore' });
  await p.goto(BASE + '/admin/system'); await p.screenshot({ path: out('ms-23-system-loan-down.png'), fullPage: true });
  await p.click('[data-testid=logout]');
  await login('student@libratrack.edu', 'Student@123');
  await p.goto(BASE + '/books/4'); await p.screenshot({ path: out('ms-24-degraded-book-page.png'), fullPage: true });
  execSync('docker compose start loan-service', { cwd, stdio: 'ignore' });
  await b.close();
  console.log('done');
})();
