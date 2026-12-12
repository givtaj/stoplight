// Run against the local static preview, using the project's existing Playwright installation.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../extension')] }));
const url = new URL(process.argv[2] || 'http://127.0.0.1:8000/');
assert.equal(url.hostname, '127.0.0.1');
const store = 'https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk';
const issues = [];

async function exercise(browser, phone) {
  const page = await browser.newPage(phone ? {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce'
  } : { viewport: { width: 1366, height: 768 } });
  page.on('pageerror', e => issues.push(e.message));
  page.on('console', m => { if (m.type() === 'error') issues.push(m.text()); });
  page.on('response', r => { if (!r.ok()) issues.push(r.url() + ' ' + r.status()); });
  await page.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin === url.origin && req.method() === 'GET'
        && ['document', 'stylesheet', 'font', 'script', 'image'].includes(req.resourceType())) {
      return route.continue();
    }
    issues.push('Unexpected request ' + req.url());
    return route.abort();
  });
  await page.goto(url.href);
  await page.evaluate(() => document.fonts.ready);
  const el = key => page.locator('[data-' + key + ']');
  const input = page.getByRole('textbox', { name: 'Edit title' });
  const click = key => phone ? el(key).tap() : el(key).click();
  const focusIs = locator => locator.evaluate(e => e === document.activeElement);
  const readJSON = async name => JSON.parse(await page.locator('.' + name + ' code').textContent());
  const receive = async (version, title) => {
    await click(version);
    if (!phone) await page.locator('[data-phase=received]').waitFor({ timeout: 3000 });
    assert.equal(await el('result').textContent(), title);
    assert.equal(await el('state').textContent(), 'Sent');
    assert.ok((await el('receipt').textContent()).includes(title));
    assert.deepEqual(await readJSON('original'), { title: 'Red light' });
  };
  assert.equal(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl')), false);
  assert.match(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /connect-src 'none'/);
  assert.equal(await page.locator('a.store').count(), 2);
  for (const link of await page.locator('a.store').all()) assert.equal(await link.getAttribute('href'), store);
  for (const [name, href] of [
    ['Aidin Givtaj', 'https://givtaj.github.io/'],
    ['Case study', 'https://givtaj.github.io/projects/stoplight/']
  ]) {
    const link = page.locator('footer').getByRole('link', { name, exact: true });
    assert.ok(await link.isVisible(), name + ' must be visible in the footer');
    assert.equal(await link.getAttribute('href'), href);
  }
  const missing = await page.locator('a[href^="#"]').evaluateAll(links =>
    links.filter(a => !document.getElementById(a.hash.slice(1))).map(a => a.hash));
  assert.deepEqual(missing, []);
  assert.equal(await el('state').textContent(), 'Held');
  assert.equal(await input.inputValue(), 'Green light');
  if (!phone) {
    await page.keyboard.press('Tab');
    assert.ok(await focusIs(page.locator('.skip')));
    await page.keyboard.press('Enter');
    assert.ok(await focusIs(page.locator('#demo')));
    await page.keyboard.press('Tab');
    assert.ok(await focusIs(el('reset')));
    await page.keyboard.press('Tab');
    assert.ok(await focusIs(input));
  }
  await click('preset');
  assert.equal(await input.inputValue(), 'Red light');
  assert.ok(await el('edited').isDisabled());
  await click('preset');
  await receive('edited', 'Green light');
  assert.ok(await focusIs(el('receipt')));
  await click('replay');
  assert.ok(await focusIs(phone ? el('reset') : input));
  const custom = 'A "quote" <b> & \\ 🚦';
  await input.fill(custom);
  assert.deepEqual(await readJSON('edited'), { title: custom });
  await receive('original', 'Red light');
  await click('reset');
  await input.fill('  ');
  assert.ok(await el('edited').isDisabled());
  await input.fill(custom);
  await receive('edited', custom);
  assert.equal(await el('result').locator('*').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  await click('reset');
  if (!phone) {
    await el('edited').focus();
    await page.keyboard.press('Enter');
    assert.equal(await el('state').textContent(), 'Sending');
    await click('reset');
    await page.waitForTimeout(1000);
    assert.equal(await el('result').textContent(), 'Waiting…');
    assert.equal(await el('state').textContent(), 'Held');
    assert.ok(await el('copy-link').isHidden());
  } else {
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async value => { window.copied = value; } }
    }));
    await click('copy-link');
    assert.equal(await page.evaluate(() => window.copied), 'https://stoplight.givtaj.workers.dev/');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => { throw new Error('Denied'); } }
    }));
    await click('copy-link');
    assert.ok(await el('copy-address').isVisible());
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await click('copy-link');
    assert.ok(await el('copy-address').isVisible());
    assert.equal(await el('copy-address').inputValue(), 'https://stoplight.givtaj.workers.dev/');
    assert.ok(await focusIs(el('copy-address')));
  }
  await page.close();
  console.log(phone ? 'Touch, reduced motion and copy fallback passed.' : 'Keyboard, animated delivery and cancellation passed.');
}

async function layout(browser) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto(url.href);
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.locator('.wire').isVisible());
  for (const width of [320, 360, 375, 390, 430, 540, 740, 768, 801, 950, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    await page.locator('#demo input').fill('W'.repeat(40));
    for (const action of ['edited', 'replay']) {
      const bad = await page.evaluate(() => Array.from(document.querySelectorAll('body, .inspector, .comparison > div, .node p, .node h3, .controls, .summary, .editor, .choices'))
        .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className || e.tagName));
      assert.deepEqual(bad, [], 'Overflow at ' + width + 'px in ' + bad);
      await page.locator('[data-' + action + ']').click();
    }
  }
  await page.close();
  console.log('13 viewport widths and canvas fallback passed.');
}

(async () => {
  const browser = await chromium.launch({ args: ['--disable-webgl'] });
  try {
    await exercise(browser, false);
    await exercise(browser, true);
    await layout(browser);
    assert.deepEqual(issues, []);
    console.log('No script, CSP, console or network errors.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
