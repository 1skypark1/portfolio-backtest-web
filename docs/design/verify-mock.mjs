// Layout assertions for the two design mocks. Run from the repo root: node docs/design/verify-mock.mjs
// Widths are the roadmap's four plus Split View. Exits 1 on any failure. M4 can reuse the checks against the real app.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from './build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(here, '../../package.json'));
const { chromium } = require('playwright');

const WIDTHS = [
  [390, 844, 'phone'],
  [820, 1180, 'ipad-portrait'],
  [1180, 820, 'ipad-landscape'],
  [1440, 900, 'monitor'],
  [320, 900, 'split-narrow'],
  [507, 820, 'split-half'],
  [694, 820, 'split-wide'],
];

const account = (tab) => ['calm', 'plan', 'dollar', 'stop'].map((state) => `tab=${tab}&state=${state}`);
const SCREENS = {
  a: [...account('home'), ...account('rebalance'), 'tab=log', ...['comp', 'cond', 'cmp', 'res', 'exp'].map((p) => `tab=lab&panel=${p}`)],
  b: [...account('home'), ...account('rebalance'), 'tab=log', 'tab=lab', 'tab=lab&sub=explore', ...['weights', 'period', 'money', 'rebal', 'cmp'].map((p) => `tab=lab&edit=${p}`)],
};

function audit() {
  const problems = [];
  const vw = innerWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const st = getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden';
  };
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className.baseVal ?? el.className).split(' ')[0]} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 18)}"`;

  if (document.documentElement.scrollWidth > vw) problems.push(`page scrollWidth ${document.documentElement.scrollWidth} > ${vw}`);

  for (const el of document.querySelectorAll('.view *, .nav *')) {
    if (el.closest('svg') && el.tagName !== 'svg') continue;
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) problems.push(`outside viewport: ${name(el)} ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  for (const el of document.querySelectorAll('.scroll, .panels, .results, .explore, .edit__body')) {
    if (visible(el) && el.scrollWidth > el.clientWidth + 1) problems.push(`scroller overflows sideways: ${name(el)}`);
  }
  for (const el of document.querySelectorAll('button, input, select, a[href]')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    // Half a pixel of slack: transforms make getBoundingClientRect return values like 43.99998.
    if (r.height < 43.5 || r.width < 43.5) problems.push(`target under 44px: ${name(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1) problems.push(`clipped label: ${name(el)}`);
  }
  for (const group of document.querySelectorAll('.read')) {
    const items = [...group.querySelectorAll('.read__v')].filter(visible).map((e) => e.getBoundingClientRect());
    items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) problems.push(`readouts collide in .read`);
    }));
  }

  // Rising values are red with a plus; falling values are blue with a minus. Buy and sell words carry the same colours.
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  for (const el of document.querySelectorAll('.up')) {
    if (!visible(el)) continue;
    const [r, , b] = rgb(getComputedStyle(el).color);
    if (r <= b) problems.push(`.up not red: ${name(el)}`);
    if (!/[+]|매수/.test(el.textContent)) problems.push(`.up without sign: ${name(el)}`);
  }
  for (const el of document.querySelectorAll('.down')) {
    if (!visible(el)) continue;
    const [r, , b] = rgb(getComputedStyle(el).color);
    if (b <= r) problems.push(`.down not blue: ${name(el)}`);
    if (!/[−]|매도/.test(el.textContent)) problems.push(`.down without sign: ${name(el)}`);
  }
  // Any signed gain or loss written in text must carry the colour. Distance from a band is a gap, not a gain, so it stays neutral.
  for (const el of document.querySelectorAll('.view *')) {
    if (el.closest('svg') || el.closest('.up, .down, .flat, .m-row__state, .m-row__note') || !visible(el)) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
    if (/[+−]\d/.test(own)) problems.push(`signed value without colour: ${name(el)} "${own.trim().slice(0, 24)}"`);
  }
  if (!getComputedStyle(document.body).fontVariantNumeric.includes('tabular-nums')) problems.push('body is not tabular-nums');
  const fake = document.querySelector('[data-testid="fake-note"]');
  if (!fake || !visible(fake) || !fake.textContent.includes('가짜')) problems.push('fake-number note not visible');
  return problems;
}

function navShape() {
  const nav = document.querySelector('.nav').getBoundingClientRect();
  const view = document.querySelector('.view').getBoundingClientRect();
  if (nav.top >= view.bottom - 1) return 'bottom';
  return nav.width >= 180 ? 'sidebar' : 'rail';
}

function chartFits() {
  const plot = [...document.querySelectorAll('#growthPlot, #growth')].find((e) => e.getBoundingClientRect().width > 0);
  const control = [...document.querySelectorAll('input[type="range"]')].find((e) => e.getBoundingClientRect().width > 0);
  const out = { chartTop: null, chartBottom: null, screens: null, sliderVisible: null };
  // Hit-test so a chart or slider clipped by a scroller or the editor counts as not visible.
  const reachable = (el, y) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, y);
    return !!hit && (hit === el || el.contains(hit));
  };
  if (plot) {
    const r = plot.getBoundingClientRect();
    out.chartReachable = reachable(plot, r.bottom - 2);
    out.chartTop = Math.round(r.top);
    out.chartBottom = Math.round(r.bottom);
    out.screens = Number((r.top / innerHeight).toFixed(2));
  }
  if (control) {
    const r = control.getBoundingClientRect();
    out.sliderVisible = r.top >= 0 && r.bottom <= innerHeight && reachable(control, r.top + r.height / 2);
  }
  return out;
}

const expectNav = (w) => (w < 768 ? 'bottom' : w < 1440 ? 'rail' : 'sidebar');

// Drives the controls: a slider keeps the sum at 100 and moves the chart; a typed number goes stale without moving it.
async function interact(page, opt, file) {
  const problems = [];
  const plot = opt === 'a' ? '#growthPlot' : '#growth';
  await page.goto('about:blank');
  await page.goto(`${file}#${opt === 'a' ? 'tab=lab&panel=comp' : 'tab=lab&edit=weights'}`);
  const read = () => page.evaluate((sel) => ({
    d: document.querySelector(`${sel} path.ch-line:last-of-type`)?.getAttribute('d'),
    top: Math.round(document.querySelector(sel).getBoundingClientRect().top),
    sum: document.querySelector('#sumVal').textContent,
    stale: !!document.querySelector('.stale'),
    final: document.querySelector('#readouts, #answer').textContent,
  }), plot);
  const before = await read();
  await page.$eval('[data-w="QQQM"]', (el) => { el.value = 70; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(30);
  const moved = await read();
  if (moved.sum !== '100%') problems.push(`slider left the sum at ${moved.sum}`);
  if (moved.stale) problems.push('slider made the result stale');
  if (moved.d === before.d) problems.push('slider did not move the chart');
  if (moved.top !== before.top) problems.push(`slider moved the chart ${before.top} -> ${moved.top}`);
  await page.$eval('[data-n="GLDM"]', (el) => { el.value = 40; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(30);
  const held = await read();
  if (!held.stale || held.sum === '100%') problems.push('typed number did not hold the result');
  if (held.d !== moved.d) problems.push('chart changed while the sum was off');
  if (held.top !== moved.top) problems.push(`stale message moved the chart ${moved.top} -> ${held.top}`);
  if (held.final !== moved.final) problems.push('readouts changed while the sum was off');
  await page.click('#fillBtn');
  await page.waitForTimeout(30);
  const fixed = await read();
  if (fixed.sum !== '100%' || fixed.stale) problems.push(`fill button left the sum at ${fixed.sum}`);
  return problems;
}

// The app's file preview opens a page as a data: URL with no neighbouring files, so each built page must stand alone.
async function standalone(page) {
  const problems = [];
  const open = async (name) => {
    const html = readFileSync(resolve(here, name));
    await page.goto(`data:text/html;base64,${html.toString('base64')}`);
    await page.waitForTimeout(400);
  };
  for (const name of ['option-a.html', 'option-b.html']) {
    const errors = [];
    const onError = (e) => errors.push(e.message);
    page.on('pageerror', onError);
    await open(name);
    const state = await page.evaluate(() => ({ mock: typeof window.Mock, on: document.querySelectorAll('.is-on').length, charts: document.querySelectorAll('svg.mock-chart').length }));
    if (state.mock !== 'object' || state.on !== 1 || state.charts < 1) problems.push(`${name} as data: URL: ${JSON.stringify(state)}`);
    await page.click('.tab[data-tab="lab"]');
    await page.waitForTimeout(100);
    if (!(await page.evaluate(() => document.querySelector('[data-screen="lab"]').classList.contains('is-on')))) problems.push(`${name} as data: URL: tab switch failed`);
    if (errors.length) problems.push(`${name} as data: URL: ${errors.join('; ')}`);
    page.off('pageerror', onError);
  }
  await open('index.html');
  const frames = async () => Promise.all(page.frames().slice(1).map((f) => f.evaluate(() => ({ on: document.querySelector('.is-on')?.dataset.screen, charts: document.querySelectorAll('svg.mock-chart').length, title: document.title }))));
  let shown = await frames();
  if (shown.length !== 4 || shown.some((f) => f.on !== 'lab' || f.charts < 1)) problems.push(`index frames: ${JSON.stringify(shown)}`);
  await page.click('#opt button[data-v="b"]');
  await page.click('#tab button[data-v="tab=rebalance&state=plan"]');
  await page.waitForTimeout(500);
  shown = await frames();
  if (shown.length !== 4 || shown.some((f) => f.on !== 'rebalance' || !f.title.includes('B'))) problems.push(`index after switching: ${JSON.stringify(shown)}`);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (over > 0) problems.push(`index overflows sideways by ${over}px`);
  return problems;
}

const stale = Object.entries(build()).filter(([name, text]) => readFileSync(resolve(here, name), 'utf8') !== text).map(([name]) => name);

const browser = await chromium.launch();
let failures = 0;
let checked = 0;
const v1 = [];
if (stale.length) {
  failures += stale.length;
  console.log(`FAIL out of date, run node docs/design/build.mjs: ${stale.join(', ')}`);
}

for (const scheme of ['light', 'dark']) {
  for (const [w, h, label] of WIDTHS) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, hasTouch: true });
    const page = await context.newPage();
    // NO_WEBFONT=1 checks B with its fallback serif, in case the font never loads.
    if (process.env.NO_WEBFONT) await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const opt of ['a', 'b']) {
      const file = pathToFileURL(resolve(here, `option-${opt}.html`)).href;
      for (const hash of SCREENS[opt]) {
        await page.goto('about:blank');
        await page.goto(`${file}#${hash}`);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(60);
        const problems = await page.evaluate(audit);
        const nav = await page.evaluate(navShape);
        if (nav !== expectNav(w)) problems.push(`nav is ${nav}, expected ${expectNav(w)}`);
        if (hash === 'tab=lab&panel=comp' || hash === 'tab=lab' || hash === 'tab=lab&edit=weights') {
          const fit = await page.evaluate(chartFits);
          if (fit.chartTop === null || fit.chartBottom > h || !fit.chartReachable) problems.push(`first chart does not fit the first screen: ${JSON.stringify(fit)}`);
          if (hash !== 'tab=lab' && !fit.sliderVisible) problems.push(`slider not on screen with the chart: ${JSON.stringify(fit)}`);
          if (scheme === 'light') v1.push({ option: opt, width: w, hash, ...fit });
        }
        checked += 1;
        if (problems.length) {
          failures += problems.length;
          console.log(`FAIL ${opt} ${label}(${w}) ${scheme} #${hash}`);
          [...new Set(problems)].slice(0, 12).forEach((p) => console.log(`  ${p}`));
        }
      }
    }
    if (scheme === 'light') {
      const alone = await standalone(page);
      checked += 3;
      if (alone.length) {
        failures += alone.length;
        console.log(`FAIL standalone ${label}(${w})`);
        alone.forEach((p) => console.log(`  ${p}`));
      }
      for (const opt of ['a', 'b']) {
        const file = pathToFileURL(resolve(here, `option-${opt}.html`)).href;
        const problems = await interact(page, opt, file);
        await page.goto('about:blank');
        await page.goto(`${file}#tab=lab${opt === 'a' ? '&panel=cmp' : '&edit=cmp'}`);
        await page.$$eval('[data-other]', (els) => els.forEach((b) => { if (b.getAttribute('aria-pressed') !== 'true') b.click(); }));
        await page.waitForTimeout(40);
        problems.push(...(await page.evaluate(audit)).map((p) => `three comparisons: ${p}`));
        await page.goto('about:blank');
        await page.goto(`${file}#tab=rebalance&state=calm`);
        if (opt === 'a') await page.click('#rbSeg button:nth-child(2)');
        await page.waitForTimeout(30);
        problems.push(...(await page.evaluate(audit)).map((p) => `extra money: ${p}`));
        checked += 3;
        if (problems.length) {
          failures += problems.length;
          console.log(`FAIL ${opt} ${label}(${w}) interaction`);
          [...new Set(problems)].slice(0, 12).forEach((p) => console.log(`  ${p}`));
        }
      }
    }
    if (errors.length) {
      failures += errors.length;
      console.log(`PAGE ERRORS ${label}: ${errors.join('; ')}`);
    }
    await context.close();
  }
}
await browser.close();
console.table(v1);
console.log(`checked ${checked} screen states, ${failures} problems`);
process.exit(failures ? 1 : 0);
