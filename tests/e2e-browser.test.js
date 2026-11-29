/**
 * End-to-end browser test for LibraTrack.
 * Drives a real Chrome browser through every page and interactive element,
 * asserts the expected result of each step and saves a screenshot.
 *
 * Usage:  node e2e-browser.test.js <baseUrl> <screenshotPrefix>
 *   e.g.  node e2e-browser.test.js http://localhost:3000 mono
 * The same test is run against the monolith and the microservices version,
 * which proves that the migration did not change the behaviour.
 */
const path = require('path');
const fs = require('fs');
let playwright;
try { playwright = require('playwright'); } catch (_) { playwright = require('/opt/npm-tools/node_modules/playwright'); }

const BASE = process.argv[2] || 'http://localhost:3000';
const PREFIX = process.argv[3] || 'run';
const SHOTS = path.join(__dirname, '..', 'docs', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let shotNo = 0;

async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('  ✔', name);
  } catch (e) {
    results.push({ name, ok: false, error: e.message.split('\n')[0] });
    console.log('  ✘', name, '→', e.message.split('\n')[0]);
  }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }

(async () => {
  const browser = await playwright.chromium.launch({ executablePath: fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const jsErrors = [];
  page.on('pageerror', (e) => jsErrors.push(e.message));
  page.on('dialog', (d) => d.accept()); // confirm() before delete
  const shot = async (name) => { shotNo += 1; await page.screenshot({ path: path.join(SHOTS, `${PREFIX}-${String(shotNo).padStart(2, '0')}-${name}.png`), fullPage: true }); };
  const flash = async () => (await page.locator('.flash').allTextContents()).join(' ');
  const email = `test.${Date.now()}@libratrack.edu`;

  console.log(`Testing ${BASE}`);

  // ---------- Public pages ----------
  await step('Home page loads with hero, search box and recent books', async () => {
    await page.goto(BASE + '/');
    expect(await page.locator('.hero h1').isVisible(), 'hero missing');
    expect((await page.locator('.book-card').count()) === 4, 'expected 4 recent books');
    await shot('home');
  });

  await step('Hero search submits to the catalog and filters results', async () => {
    await page.fill('.hero-search input', 'micro');
    await page.click('.hero-search button');
    await page.waitForURL(/\/books\?q=micro/);
    const rows = await page.locator('#books-table tbody tr').count();
    expect(rows === 2, `expected 2 microservice books, got ${rows}`);
    await shot('search-results');
  });

  await step('Category dropdown auto-submits and filters', async () => {
    await page.goto(BASE + '/books');
    await Promise.all([page.waitForURL(/category=Cloud/), page.selectOption('select[name=category]', 'Cloud Computing')]);
    const cats = await page.locator('#books-table tbody .pill').allTextContents();
    expect(cats.length === 2 && cats.every((c) => c === 'Cloud Computing'), 'category filter wrong');
    await shot('category-filter');
  });

  await step('Pagination shows page 2 of the catalog', async () => {
    await page.goto(BASE + '/books');
    expect((await page.locator('#books-table tbody tr').count()) === 8, 'page 1 should have 8 rows');
    await page.click('.pager a:has-text("2")');
    await page.waitForURL(/page=2/);
    expect((await page.locator('#books-table tbody tr').count()) === 4, 'page 2 should have 4 rows');
    await shot('catalog-page2');
  });

  await step('Book detail page shows info, rating and existing review', async () => {
    await page.goto(BASE + '/books?q=Design%20Patterns');
    await page.click('#books-table tbody tr a >> nth=0');
    expect((await page.locator('h1').textContent()).includes('Design Patterns'), 'wrong book');
    expect((await page.locator('.review').count()) >= 1, 'seeded review missing');
    expect(await page.locator('a:has-text("Log in to borrow")').isVisible(), 'guest should see login-to-borrow');
    await shot('book-detail-guest');
  });

  await step('Protected page redirects a guest to login', async () => {
    await page.goto(BASE + '/loans');
    expect(page.url().includes('/login'), 'not redirected');
    expect((await flash()).includes('Please log in'), 'no login message');
  });

  // ---------- Registration & login ----------
  await step('Register form: client-side validation blocks bad input', async () => {
    await page.goto(BASE + '/register');
    await page.fill('input[name=full_name]', 'Al');
    await page.fill('input[name=email]', 'not-an-email');
    await page.fill('input[name=password]', 'secret1');
    await page.fill('input[name=confirm]', 'different');
    await page.click('button[type=submit]');
    expect((await page.locator('.field-error').count()) >= 3, 'expected validation messages');
    expect(page.url().endsWith('/register'), 'form should not submit');
    await shot('register-validation');
  });

  await step('Register a new member account', async () => {
    await page.fill('input[name=full_name]', 'Test Student');
    await page.fill('input[name=email]', email);
    await page.fill('input[name=password]', 'secret123');
    await page.fill('input[name=confirm]', 'secret123');
    await page.click('button[type=submit]');
    await page.waitForURL(/\/books/);
    expect((await flash()).includes('Welcome to LibraTrack'), 'no welcome message');
    expect((await page.locator('.who').textContent()).includes('Test Student'), 'not logged in');
    await shot('registered');
  });

  await step('Duplicate e-mail registration is rejected by the server', async () => {
    await page.click('[data-testid=logout]');
    await page.goto(BASE + '/register');
    await page.fill('input[name=full_name]', 'Someone Else');
    await page.fill('input[name=email]', email);
    await page.fill('input[name=password]', 'secret123');
    await page.fill('input[name=confirm]', 'secret123');
    await page.click('button[type=submit]');
    expect((await flash()).includes('already exists'), 'duplicate not rejected');
  });

  await step('Login with a wrong password shows an error', async () => {
    await page.goto(BASE + '/login');
    await page.fill('input[name=email]', email);
    await page.fill('input[name=password]', 'wrongpass');
    await page.click('button[type=submit]');
    expect((await flash()).includes('Invalid email or password'), 'no error');
    await shot('login-error');
  });

  await step('Login with correct credentials', async () => {
    await page.fill('input[name=email]', email);
    await page.fill('input[name=password]', 'secret123');
    await page.click('button[type=submit]');
    await page.waitForURL(/\/books/);
    expect(await page.locator('[data-testid=logout]').isVisible(), 'not logged in');
  });

  // ---------- Borrowing ----------
  const borrow = async (q) => {
    await page.goto(BASE + '/books?q=' + encodeURIComponent(q));
    await page.click('#books-table tbody tr a >> nth=0');
    await page.click('#borrow-btn');
    await page.waitForLoadState();
  };

  await step('Borrow a book: availability decreases and loan is listed', async () => {
    await page.goto(BASE + '/books?q=Building%20Microservices');
    await page.click('#books-table tbody tr a >> nth=0');
    const before = await page.locator('#availability').textContent();
    await shot('book-detail-member');
    await page.click('#borrow-btn');
    await page.waitForURL(/\/loans/);
    expect((await flash()).includes('Book borrowed'), 'no borrow message');
    expect((await page.locator('#loans-table tbody tr').count()) === 1, 'loan missing');
    await page.click('#loans-table a');
    const after = await page.locator('#availability').textContent();
    expect(parseInt(after, 10) === parseInt(before, 10) - 1, `availability not decreased (${before} -> ${after})`);
  });

  await step('Borrow limit: a 4th simultaneous loan is refused', async () => {
    await borrow('Clean Code');
    await borrow('Kubernetes');
    await borrow('Python Crash Course');
    expect((await flash()).includes('already have 3 active loans'), 'limit not enforced');
    await shot('borrow-limit');
  });

  await step('Write a review for a borrowed book (star rating widget)', async () => {
    await page.goto(BASE + '/books?q=Building%20Microservices');
    await page.click('#books-table tbody tr a >> nth=0');
    await page.click('label[for=star5]');
    await page.fill('textarea[name=comment]', 'Great introduction to service decomposition.');
    await page.click('.review-form button');
    expect((await flash()).includes('Thank you for your review'), 'no review message');
    expect((await page.locator('.review').first().textContent()).includes('Great introduction'), 'review not shown');
    await shot('review-added');
  });

  await step('My loans page shows counters and return button works', async () => {
    await page.goto(BASE + '/loans');
    expect((await page.locator('.stat-n').first().textContent()).trim() === '3 / 3', 'active counter wrong');
    await shot('my-loans');
    await page.click('#loans-table tbody tr >> nth=0 >> button:has-text("Return")');
    expect((await flash()).includes('returned'), 'no return message');
    expect((await page.locator('.stat-n').first().textContent()).trim() === '2 / 3', 'counter not updated');
    await shot('returned');
  });

  await step('Members cannot open the admin area (403)', async () => {
    const resp = await page.goto(BASE + '/admin');
    expect(resp.status() === 403, 'expected 403, got ' + resp.status());
  });

  await step('Responsive mobile menu toggles', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(BASE + '/books');
    expect(!(await page.locator('#nav').isVisible()), 'nav should be hidden on mobile');
    await page.click('#menuToggle');
    expect(await page.locator('#nav').isVisible(), 'nav should open');
    await shot('mobile-menu');
    await page.setViewportSize({ width: 1280, height: 860 });
  });

  await step('Dismiss button closes a flash message', async () => {
    await page.goto(BASE + '/books?msg=hello');
    await page.click('.flash-close');
    expect((await page.locator('.flash').count()) === 0, 'flash not removed');
  });

  // ---------- Administration ----------
  await step('Admin login and dashboard statistics', async () => {
    await page.click('[data-testid=logout]');
    await page.goto(BASE + '/login');
    await page.fill('input[name=email]', 'admin@libratrack.edu');
    await page.fill('input[name=password]', 'Admin@123');
    await page.click('button[type=submit]');
    await page.goto(BASE + '/admin');
    expect((await page.locator('.stat').count()) === 6, 'stats missing');
    expect((await page.locator('.bar-row').count()) >= 5, 'category chart missing');
    await shot('admin-dashboard');
  });

  await step('Admin loans view: filters active / overdue / returned / all', async () => {
    await page.click('.tabs a:has-text("Loans")');
    for (const s of ['Overdue', 'Returned', 'All', 'Active']) {
      await page.click(`.filters a:has-text("${s}")`);
      await page.waitForURL(new RegExp('status=' + s.toLowerCase()));
    }
    await page.click('.filters a:has-text("Overdue")');
    expect((await page.locator('.badge-danger').count()) >= 1, 'seeded overdue loan missing');
    await shot('admin-overdue');
  });

  await step('Admin marks an overdue loan as returned (fine computed)', async () => {
    await page.click('button:has-text("Mark returned") >> nth=0');
    expect((await flash()).includes('Late fee'), 'fine not applied');
    await shot('admin-returned-fine');
  });

  await step('Admin users page: change a role with the dropdown', async () => {
    await page.click('.tabs a:has-text("Users")');
    const sel = page.locator(`tr:has-text("${email}") select`);
    await Promise.all([page.waitForURL(/msg=Role/), sel.selectOption('admin')]);
    expect((await page.locator(`tr:has-text("${email}") select`).inputValue()) === 'admin', 'role not saved');
    await Promise.all([page.waitForURL(/msg=Role/), page.locator(`tr:has-text("${email}") select`).selectOption('member')]);
    await shot('admin-users');
  });

  await step('Add book: validation errors, then successful creation', async () => {
    await page.goto(BASE + '/books/new');
    await page.click('button[type=submit]');
    expect((await page.locator('.field-error').count()) >= 3, 'client validation missing');
    await shot('add-book-validation');
    await page.fill('input[name=isbn]', '9780000000017');
    await page.fill('input[name=category]', 'DevOps');
    await page.fill('input[name=title]', 'The Phoenix Project');
    await page.fill('input[name=author]', 'Gene Kim');
    await page.fill('input[name=published_year]', '2013');
    await page.fill('input[name=total_copies]', '2');
    await page.fill('textarea[name=description]', 'A novel about IT, DevOps, and helping your business win.');
    await page.click('button[type=submit]');
    expect((await flash()).includes('Book added'), 'book not added');
    await shot('book-added');
  });

  await step('Duplicate ISBN is rejected by the server', async () => {
    await page.goto(BASE + '/books/new');
    await page.fill('input[name=isbn]', '9780000000017');
    await page.fill('input[name=category]', 'DevOps');
    await page.fill('input[name=title]', 'Duplicate');
    await page.fill('input[name=author]', 'Someone');
    await page.fill('input[name=total_copies]', '1');
    await page.click('button[type=submit]');
    expect((await flash()).includes('already exists'), 'duplicate ISBN accepted');
  });

  await step('Edit book', async () => {
    await page.goto(BASE + '/books?q=Phoenix');
    await page.click('#books-table tbody tr a >> nth=0');
    await page.click('a:has-text("Edit")');
    await page.fill('input[name=total_copies]', '5');
    await page.click('button[type=submit]');
    expect((await flash()).includes('Book updated'), 'not updated');
    expect((await page.locator('#availability').textContent()).includes('5 of 5'), 'copies not updated');
  });

  await step('Delete book (with confirmation dialog)', async () => {
    await page.click('button:has-text("Delete")');
    await page.waitForURL(/\/books\?msg=/);
    expect((await flash()).includes('removed from the catalog'), 'not deleted');
    await page.goto(BASE + '/books?q=Phoenix');
    expect((await page.locator('#books-table').count()) === 0, 'book still listed');
  });

  await step('Book with copies on loan cannot be deleted', async () => {
    await page.goto(BASE + '/books?q=Clean%20Code');
    await page.click('#books-table tbody tr a >> nth=0');
    await page.click('button:has-text("Delete")');
    expect((await flash()).includes('still on loan'), 'delete not blocked');
  });

  await step('Unknown URL shows the 404 page', async () => {
    const resp = await page.goto(BASE + '/does-not-exist');
    expect(resp.status() === 404 && (await page.locator('h1').textContent()).includes('Not found'), '404 page wrong');
    await shot('not-found');
  });

  await step('Logout', async () => {
    await page.click('[data-testid=logout]');
    expect((await flash()).includes('logged out'), 'not logged out');
  });

  await step('No JavaScript errors on any page', async () => { expect(jsErrors.length === 0, jsErrors.join('; ')); });

  await browser.close();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  fs.writeFileSync(path.join(SHOTS, `${PREFIX}-results.json`), JSON.stringify({ base: BASE, date: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  process.exit(passed === results.length ? 0 : 1);
})();
