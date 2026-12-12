// The favourites: the star of the directory adds a colleague, the top bar and the phone page show it at once (soft navigation, no reload); the editor of
// "Meine Telefonie" puts favourites into categories and adds a number; the phone page groups them; a click on a favourite starts a call to its extension;
// "back to the defaults" shows the favourites of the administration again. Nobody is called for real: the dial is caught before it leaves the browser.
//
//   node favourites.js http://localhost:6050 [--shots]     (--shots: also docs/images/favourites.png and favourites-edit.png)
//
// Needs colleagues with extensions (the sample data of Administration → System is enough). The administrator's own list is reset at the end.

const path = require('path');
const { chromium, base, admin, signIn, openPhone, launchOptions } = require('./lib');

const shots = process.argv.includes('--shots');
const images = path.join(__dirname, '..', '..', 'docs', 'images');

function check(condition, message) {
  if (!condition) { throw new Error(message); }
  console.log('ok  ' + message);
}

async function main() {
  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({ permissions: ['microphone'], locale: 'de-DE', viewport: { width: 1400, height: 900 } });
  // every dial is caught before it reaches the server: recorded, never sent
  await context.addInitScript(() => {
    window.__dialled = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try { const m = JSON.parse(data); if (m && m.t === 'dial') { window.__dialled.push(m.number); return; } } catch (e) { /* not JSON */ }
      return send.call(this, data);
    };
  });
  const errors = [];
  const page = await signIn(context, admin);
  page.on('pageerror', (e) => errors.push(e.message));

  // start from the defaults
  await page.goto(base + '/Account/Telephony?tab=favourites');
  const reset = await page.$('form[action*="ResetFavourites"] button');
  if (reset) {
    await reset.click();
    await page.click('.mat-dialog button[value="ok"]');
    await page.waitForSelector('form[action*="ResetFavourites"]', { state: 'detached', timeout: 10000 });
  }

  // 1. the star of the directory: on, and the top bar shows the colleague without a reload
  await page.goto(base + '/Directory');
  const marker = await page.evaluate(() => { window.__notReloaded = true; return true; });
  const row = page.locator('.mat-itemlist .mat-item', { has: page.locator('.mp-star:not(.is-on)') }).first();
  const name = (await row.locator('.mat-item__title').textContent()).trim();
  await row.locator('.mp-star').click();
  await page.waitForSelector('.mp-star.is-on', { timeout: 10000 });
  check(marker && await page.evaluate(() => window.__notReloaded === true), 'the star posts through the soft navigation (no full load)');
  await page.waitForFunction((n) => [...document.querySelectorAll('[data-top-vips] [data-vip]')].some((b) => (b.getAttribute('aria-label') || '').startsWith(n)), name, { timeout: 10000 });
  check(true, `the top bar shows ${name} as a favourite`);

  // 2. the editor: a category for the colleague, a number with a name in another category
  await page.goto(base + '/Account/Telephony?tab=favourites');
  const rows = page.locator('[data-rows="Favourites"] [data-row]');
  const count = await rows.count();
  for (let i = 0; i < count; i++) {
    await rows.nth(i).locator('[data-row-field="Category"]').fill('Team');
  }
  await page.click('[data-rows="Favourites"] [data-rows-add]');
  const fresh = rows.nth(count);
  await fresh.locator('[data-row-field="Kind"]').selectOption('Number');
  await fresh.locator('[data-row-field="Number"]').fill('+49 30 1234567');
  await fresh.locator('[data-row-field="Label"]').fill('Empfang Kunde A');
  await fresh.locator('[data-row-field="Category"]').fill('Kunden');
  await page.click('form[action$="handler=Favourites"] button.mat-btn--primary[type="submit"]');
  await page.waitForFunction(() => document.querySelector('form[action*="ResetFavourites"]'), null, { timeout: 10000 });
  check(await rows.count() === count + 1, 'the editor saved the list (own list, "back to the defaults" is offered)');
  if (shots) {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.screenshot({ path: path.join(images, 'favourites-edit.png'), caret: 'initial' });
  }

  // 3. the phone page: the categories in order, the colleague with the state
  await openPhone(page);
  await page.waitForSelector('[data-favs] .mp-favs__title', { timeout: 10000 });
  const titles = await page.$$eval('[data-favs] .mp-favs__title', (l) => l.map((h) => h.textContent.trim()));
  check(titles.join(',') === 'Team,Kunden', 'the phone page groups the favourites: ' + titles.join(', '));
  const items = await page.$$eval('[data-favs] [data-fav] .mat-item__title', (l) => l.map((t) => t.textContent.trim()));
  check(items.includes(name) && items.includes('Empfang Kunde A'), 'the phone page shows ' + items.join(', '));
  check(await page.locator('[data-people] .mp-star.is-on').count() >= 1, 'the colleague list shows the star on');
  if (shots) {
    await page.screenshot({ path: path.join(images, 'favourites.png'), caret: 'initial' });
  }

  // 4. a click on a favourite dials its number (caught here: nobody is called)
  await page.click('[data-favs] [data-fav]:has-text("Empfang Kunde A")');
  await page.waitForFunction(() => window.__dialled.length > 0, null, { timeout: 5000 });
  check((await page.evaluate(() => window.__dialled))[0] === '+49301234567', 'a click on the number favourite dials it (caught, not sent)');

  // 5. the star of the phone page takes the colleague away again
  await page.locator('[data-people] .mp-star.is-on').first().click();
  await page.waitForFunction((n) => ![...document.querySelectorAll('[data-favs] [data-fav] .mat-item__title')].some((t) => t.textContent.trim() === n), name, { timeout: 10000 });
  check(true, 'the star of the phone page removes the colleague');

  // 6. back to the defaults
  await page.goto(base + '/Account/Telephony?tab=favourites');
  await page.click('form[action*="ResetFavourites"] button');
  await page.click('.mat-dialog button[value="ok"]');
  await page.waitForSelector('form[action*="ResetFavourites"]', { state: 'detached', timeout: 10000 });
  check(true, 'back to the default favourites');

  check(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
}

main().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
