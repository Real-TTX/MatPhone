// The top bar and the call manager: A finds B with the search of the top bar and calls with Enter; B sends the ringing call to the own mailbox; A redials
// with the redial button; B redirects the ringing call to a colleague who is away (it ends in that mailbox); A calls B once more and hangs up before B
// answers: B's bell counts the missed call, opening the bell marks it seen. B's state panel switches "do not disturb" on and off.
//
//   node top.js http://localhost:6050
//
// The people and the setup: lib.js.

const { chromium, admin, callee, collectPeers, signIn, ensureCallee, openPhone, launchOptions } = require('./lib');

const kind = (page) => page.$eval('[data-call-manager] [data-call] [data-call-kind]', (e) => e.textContent.trim()).catch(() => '');
const ringing = (page) => page.waitForSelector('[data-call-manager] [data-call] [data-call-accept]:visible', { timeout: 10000 });
const gone = (page) => page.waitForFunction(() => !document.querySelector('[data-call-manager] [data-call] [data-call-hangup]:not([hidden]), [data-call-manager] [data-call] [data-call-accept]:not([hidden])'), null, { timeout: 15000 });
const missedCount = (page) => page.evaluate(() => { document.dispatchEvent(new CustomEvent('mp:bell')); return new Promise((r) => setTimeout(() => r(document.querySelectorAll('#mp-bell [data-top-missed] li').length), 1200)); });
const connected = (page) => page.waitForFunction(() => document.querySelector('[data-call-manager] [data-call] [data-call-timer]')?.textContent.includes(':'), null, { timeout: 15000 });

async function main() {
  const browser = await chromium.launch(launchOptions);
  const options = { permissions: ['microphone'], locale: 'de-DE', viewport: { width: 1400, height: 860 } };
  const a = await browser.newContext(options);
  const b = await browser.newContext(options);
  await a.addInitScript(collectPeers);
  await b.addInitScript(collectPeers);
  const errors = [];

  const pa = await signIn(a, admin);
  pa.on('pageerror', (e) => errors.push('A: ' + e.message));
  await ensureCallee(pa);
  const pb = await signIn(b, callee);
  pb.on('pageerror', (e) => errors.push('B: ' + e.message));
  await openPhone(pb);
  await pb.evaluate(() => { localStorage.removeItem('mp-bell-seen'); });
  await openPhone(pa);
  await pa.waitForSelector('[data-top-phone]:not([hidden])', { timeout: 5000 });
  const missedAtStart = await missedCount(pb);

  // 1. the search of the top bar: B by name, Enter calls
  await pa.fill('[data-top-input]', 'E2E');
  await pa.waitForSelector('[data-top-search] [data-suggest-list]:not([hidden]) [role="option"]', { timeout: 3000 });
  const options1 = await pa.$$eval('[data-top-search] [role="option"]', (l) => l.map((o) => o.textContent.trim()));
  console.log('suggestions for "E2E":', options1.join(' | '));
  await pa.press('[data-top-input]', 'Enter');
  await ringing(pb);
  console.log('B rings; A sees:', await kind(pa), '/ B sees:', await kind(pb), '/', await pb.$eval('[data-call-for]', (e) => e.hidden ? '(no for-line)' : e.textContent));

  // 2. B gives the ringing call to the own mailbox: A is connected to it
  await pb.click('[data-call-manager] [data-call-tomailbox]');
  await gone(pb);
  await connected(pa);
  console.log('B sent it to the mailbox; A sees:', await kind(pa));
  await pa.click('[data-call-manager] [data-call-hangup]');
  await gone(pa);

  // 3. redial
  const redialLabel = await pa.getAttribute('[data-top-redial]', 'aria-label');
  console.log('redial:', redialLabel);
  if (!/290/.test(redialLabel)) throw new Error('the redial button does not know 290');
  await pa.waitForTimeout(1500);
  await pa.click('[data-top-redial]');
  await ringing(pb);

  // 4. B redirects the ringing call to 201 (away: it ends in that mailbox, A is connected)
  await pb.click('[data-call-manager] [data-call-redirect]');
  await pb.fill('[data-call-manager] [data-call-target-input]', '201');
  await pb.waitForSelector('[data-call-manager] [data-call-target] [role="option"]', { timeout: 3000 });
  await pb.press('[data-call-manager] [data-call-target-input]', 'Enter');
  await gone(pb);
  await connected(pa);
  console.log('B redirected it to 201; A sees:', await kind(pa));
  await pa.click('[data-call-manager] [data-call-hangup]');
  await gone(pa);

  // 5. a missed call: A rings B and hangs up; B's bell counts it (the calls B sent on are no missed calls), opening the bell marks it seen
  await pa.waitForTimeout(1500);
  const missedBefore = await missedCount(pb);
  console.log("B's missed calls:", missedAtStart, '->', missedBefore, '(the two calls B sent on do not count)');
  if (missedBefore !== missedAtStart && missedBefore < 20) throw new Error('calls B sent on count as missed');
  await pa.click('[data-top-redial]');
  await ringing(pb);
  await pa.waitForTimeout(1500);
  await pa.click('[data-call-manager] [data-call-hangup]');
  await gone(pb);
  await pb.waitForFunction((n) => { document.dispatchEvent(new CustomEvent('mp:bell')); return document.querySelectorAll('#mp-bell [data-top-missed] li').length > n || n >= 20; }, missedBefore, { timeout: 15000, polling: 1500 });
  const count = await pb.$eval('[data-top-bell-count]', (e) => e.textContent);
  console.log('B\'s bell:', count, '-', await pb.getAttribute('[data-top-toggle="mp-bell"]', 'aria-label'));
  await pb.click('[data-top-toggle="mp-bell"]');
  const missed = await pb.$$eval('#mp-bell [data-top-missed] li', (l) => l.map((li) => li.textContent.replace(/\s+/g, ' ').trim()));
  console.log('missed in the bell:', missed.slice(0, 2).join(' | '));
  await pb.waitForTimeout(2000);
  await pb.keyboard.press('Escape');
  const after = await pb.$eval('[data-top-bell-count]', (e) => e.hidden ? 'none' : e.textContent);
  console.log('after opening the bell:', after);

  // 6. B's state: do not disturb on and off through the panel
  await pb.click('[data-top-me]');
  await pb.click('#mp-me label:has([data-top-dnd])');
  await pb.waitForFunction(() => /error/.test(document.querySelector('[data-top-me-dot]').className), null, { timeout: 5000 });
  const dndState = await pb.$eval('[data-top-me-state]', (e) => e.textContent);
  await pb.click('#mp-me label:has([data-top-dnd])');
  await pb.waitForFunction(() => /ok/.test(document.querySelector('[data-top-me-dot]').className), null, { timeout: 5000 });
  console.log('B\'s state with DND:', dndState, '-> back to', await pb.$eval('[data-top-me-state]', (e) => e.textContent));

  if (errors.length) throw new Error('script errors: ' + errors.join(' | '));
  await browser.close();
  console.log('OK');
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
