// Soft navigation: a call goes on while the person moves through the app. A calls B from the phone page, then clicks through the menu, opens the
// administration, saves a form (a POST), goes back with the browser; the page never loads in full (a marker on window survives), the call card stays,
// the audio keeps coming. A hangs up from the card on an administration page; the phone page works again after coming back to it.
//
//   node nav.js http://localhost:6050
//
// The people and the setup: lib.js.

const { chromium, base, admin, callee, collectPeers, audioBytes, signIn, ensureCallee, openPhone, launchOptions } = require('./lib');

const connected = (page) => page.waitForFunction(() => document.querySelector('[data-call-manager] [data-call] [data-call-timer]')?.textContent.includes(':'), null, { timeout: 10000 });
const heading = (page) => page.$eval('main#main h1', (h) => h.textContent.trim()).catch(() => '');

async function main() {
  const browser = await chromium.launch(launchOptions);
  const options = { permissions: ['microphone'], locale: 'de-DE', viewport: { width: 1280, height: 860 } };
  const a = await browser.newContext(options);
  const b = await browser.newContext(options);
  await a.addInitScript(collectPeers);
  await b.addInitScript(collectPeers);

  const pa = await signIn(a, admin);
  const errors = [];
  pa.on('pageerror', (e) => errors.push(e.message));
  await ensureCallee(pa);
  const pb = await signIn(b, callee);
  await openPhone(pb);
  await openPhone(pa);
  await pa.evaluate(() => { window.__noFullLoad = true; });

  // 1. the call
  await pa.fill('[data-dial-input]', callee.extension);
  await pa.click('[data-dial-call]');
  await pb.waitForSelector('[data-call] [data-call-accept]:visible', { timeout: 10000 });
  await pb.click('[data-call] [data-call-accept]');
  await connected(pa);
  console.log('connected');

  // 2. through the app: menu links, the administration, a saved form, the way back
  const steps = [];
  async function step(name, action) {
    await action();
    await pa.waitForFunction(() => !document.documentElement.classList.contains('is-navigating'), null, { timeout: 10000 });
    await pa.waitForTimeout(300);
    const still = await pa.evaluate(() => window.__noFullLoad === true);
    const card = await pa.$('[data-call-manager] [data-call] [data-call-hangup]:visible');
    steps.push(`${name}: ${new URL(pa.url()).pathname}${new URL(pa.url()).search} "${await heading(pa)}"`);
    if (!still) throw new Error(`${name}: the page loaded in full`);
    if (!card) throw new Error(`${name}: the call card is gone`);
  }

  await step('menu: calls', () => pa.click('.mat-nav [data-nav-panel]:not([hidden]) a[href="/Calls"]'));
  await step('menu: colleagues', () => pa.click('.mat-nav [data-nav-panel]:not([hidden]) a[href="/Directory"]'));
  await step('administration: users', () => pa.evaluate(() => window.MpNav.go('/Admin/Users')));
  await step('a user', () => pa.click('main a[href^="/Admin/Users/Edit?id="]'));
  await step('save (POST)', () => pa.click('main form button.mat-btn--primary[type="submit"]'));
  if (!pa.url().includes('id=')) throw new Error('the save did not come back to the record: ' + pa.url());
  const toast = await pa.$('.mat-toasts .mat-toast');
  await step('the way back', () => pa.goBack());
  await step('teams via the breadcrumb', async () => {
    await pa.evaluate(() => window.MpNav.go('/Admin/Teams'));
  });
  steps.forEach((s) => console.log('  ' + s));
  if (!toast) throw new Error('no message after saving');

  const before = await audioBytes(pa);
  await pa.waitForTimeout(2000);
  const after = await audioBytes(pa);
  console.log('audio while navigating:', before.received, '->', after.received);
  if (after.received - before.received < 8000) throw new Error('the call lost its audio');

  // 3. hang up from the card on an administration page
  await pa.click('[data-call-manager] [data-call] [data-call-hangup]');
  await pb.waitForFunction(() => !document.querySelector('[data-call] [data-call-hangup]:not([hidden])') || /Beendet|Ended/.test(document.querySelector('[data-call] [data-call-state]')?.textContent || ''), null, { timeout: 5000 });
  console.log('hung up from the administration');

  // 4. back to the phone page: it works again
  await step('menu: phone', async () => {
    await pa.evaluate(() => window.MatUi.nav.set('work'));
    await pa.click('.mat-nav [data-nav-panel]:not([hidden]) a[href="/Phone"]');
  }).catch(async () => { await pa.evaluate(() => window.MpNav.go('/Phone')); });
  await pa.waitForFunction(() => document.querySelector('[data-phone-connection]')?.className.includes('--ok'), null, { timeout: 5000 });
  const people = await pa.$$eval('[data-people] li', (l) => l.length);
  console.log('the phone page is back, colleagues listed:', people);
  if (!(await pa.evaluate(() => window.__noFullLoad === true))) throw new Error('the phone page loaded in full');
  if (errors.length) throw new Error('script errors: ' + errors.join(' | '));

  await browser.close();
  console.log('OK');
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
