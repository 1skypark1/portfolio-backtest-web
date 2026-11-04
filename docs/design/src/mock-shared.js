// Shared fake numbers and small SVG charts for the two design mocks. Nothing here reads data/ or public/data:
// every series comes from a seeded random generator, so the shapes and values describe no real product or account.

window.Mock = (function () {
  'use strict';

  // ------------------------------------------------------------------ seeded fake market

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function normal(r) {
    return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  }

  const START_YEAR = 2000;
  const MONTHS = (2026 - 2000) * 12 + 10;
  const months = Array.from({ length: MONTHS }, (_, i) => {
    const y = START_YEAR + Math.floor(i / 12);
    return { y, m: (i % 12) + 1, label: `${y}-${String((i % 12) + 1).padStart(2, '0')}` };
  });

  const market = (function () {
    const r = rng(20261104);
    const shocks = { 12: -0.09, 13: -0.07, 30: -0.08, 31: -0.06, 105: -0.12, 106: -0.1, 107: -0.07, 245: -0.13, 267: -0.07, 268: -0.06 };
    return months.map((_, i) => 0.006 + 0.03 * normal(r) + (shocks[i] || 0));
  })();

  // The ticker labels come from the presets in SPEC_UI.md. Their returns and data zones are invented for the mock.
  const ASSETS = {
    QQQM: { name: '나스닥 100', beta: 1.25, mean: 0.0016, noise: 0.018, seed: 11, actualFrom: 250, altUntil: 72, color: 'violet' },
    SCHD: { name: '미국 배당', beta: 0.72, mean: 0.0012, noise: 0.012, seed: 22, actualFrom: 141, altUntil: 141, color: 'green' },
    SGOV: { name: '초단기 국채', beta: 0.0, mean: 0.0024, noise: 0.0008, seed: 33, actualFrom: 233, altUntil: 233, color: 'pink' },
    GLDM: { name: '금', beta: 0.08, mean: 0.0058, noise: 0.036, seed: 44, actualFrom: 245, altUntil: 60, color: 'amber' },
    QLD: { name: '나스닥 100 2배', beta: 2.5, mean: 0.0005, noise: 0.03, seed: 55, actualFrom: 78, altUntil: 78, color: 'violet' },
    SPY: { name: 'S&P 500', beta: 1, mean: 0.0005, noise: 0.008, seed: 66, actualFrom: 0, altUntil: 0, color: 'green' },
  };

  const returns = {};
  for (const [id, a] of Object.entries(ASSETS)) {
    const r = rng(a.seed * 7919);
    returns[id] = market.map((m) => a.mean + a.beta * m + a.noise * normal(r));
  }

  // ------------------------------------------------------------------ fake backtest

  const REBALANCE = {
    none: { label: '안 함', every: 0 },
    monthly: { label: '매월', every: 1 },
    quarterly: { label: '분기마다', every: 3 },
    half: { label: '반기마다', every: 6 },
    yearly: { label: '매년', every: 12 },
    band: { label: '범위를 벗어나면', every: 0, band: 0.05 },
  };

  function simulate(weights, opts) {
    const o = Object.assign({ start: 0, rebalance: 'half', initial: 10000000 }, opts);
    const ids = Object.keys(weights).filter((k) => weights[k] > 0);
    const total = ids.reduce((s, k) => s + weights[k], 0) || 1;
    const target = Object.fromEntries(ids.map((k) => [k, weights[k] / total]));
    const rule = REBALANCE[o.rebalance] || REBALANCE.none;
    let hold = Object.fromEntries(ids.map((k) => [k, target[k] * o.initial]));
    const values = [];
    const mix = [];
    let trades = 0;
    let peak = o.initial;
    const dd = [];
    const rets = [];
    let prev = o.initial;
    for (let i = o.start; i < MONTHS; i++) {
      for (const k of ids) hold[k] *= 1 + returns[k][i];
      let v = ids.reduce((s, k) => s + hold[k], 0);
      const drifted = ids.some((k) => Math.abs(hold[k] / v - target[k]) > (rule.band || 9));
      const step = i - o.start + 1;
      if ((rule.every && step % rule.every === 0) || drifted) {
        hold = Object.fromEntries(ids.map((k) => [k, target[k] * v]));
        if (ids.length > 1) trades += 1;
      }
      v = ids.reduce((s, k) => s + hold[k], 0);
      values.push(v);
      mix.push(ids.map((k) => hold[k] / v));
      peak = Math.max(peak, v);
      dd.push(v / peak - 1);
      rets.push(v / prev - 1);
      prev = v;
    }
    const years = rets.length / 12;
    const final = values[values.length - 1] ?? o.initial;
    const cagr = Math.pow(final / o.initial, 1 / years) - 1;
    const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
    const vol = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / rets.length) * Math.sqrt(12);
    let mddIdx = 0;
    dd.forEach((d, i) => {
      if (d < dd[mddIdx]) mddIdx = i;
    });
    const annual = {};
    rets.forEach((x, i) => {
      const y = months[i + o.start].y;
      annual[y] = (1 + (annual[y] ?? 0)) * (1 + x) - 1;
    });
    const rolling = values.map((v, i) => (i >= 36 ? Math.pow(v / values[i - 36], 1 / 3) - 1 : null));
    return { ids, start: o.start, values, dd, rets, mix, annual, rolling, final, cagr, vol, mdd: dd[mddIdx], mddAt: months[mddIdx + o.start].label, sharpe: (cagr - 0.02) / vol, totalReturn: final / o.initial - 1, trades };
  }

  function actualStart(weights) {
    return Math.max(0, ...Object.keys(weights).filter((k) => weights[k] > 0).map((k) => ASSETS[k].actualFrom));
  }

  // Share of asset-months that come from the product's own record, weighted by target weight.
  function actualShare(weights, start) {
    const span = MONTHS - start;
    let sum = 0;
    let total = 0;
    for (const [k, w] of Object.entries(weights)) {
      if (!(w > 0)) continue;
      sum += w * (Math.max(0, MONTHS - Math.max(start, ASSETS[k].actualFrom)) / span);
      total += w;
    }
    return total ? sum / total : 0;
  }

  // Dragging one slider scales the others so the sum stays 100 and the chart keeps moving.
  function fixDrift(next, adjustable) {
    const drift = 100 - Object.values(next).reduce((t, v) => t + v, 0);
    if (drift && adjustable.length) {
      const big = adjustable.reduce((a, b) => (next[b] > next[a] ? b : a));
      next[big] += drift;
    }
    return next;
  }
  function spread(weights, key, value) {
    const others = Object.keys(weights).filter((k) => k !== key);
    const rest = 100 - value;
    const sum = others.reduce((t, k) => t + weights[k], 0);
    const next = Object.assign({}, weights, { [key]: value });
    others.forEach((k) => (next[k] = sum ? Math.round((weights[k] * rest) / sum) : Math.round(rest / others.length)));
    return fixDrift(next, others);
  }
  function normalize(weights) {
    const keys = Object.keys(weights);
    const sum = keys.reduce((t, k) => t + weights[k], 0);
    const next = {};
    keys.forEach((k) => (next[k] = sum ? Math.round((weights[k] * 100) / sum) : Math.round(100 / keys.length)));
    return fixDrift(next, keys);
  }

  // Extra money: one whole share at a time to whichever asset is furthest below its target.
  function fundPlan(a, fund) {
    const goal = a.total + fund;
    const value = Object.fromEntries(a.rows.map((r) => [r.id, r.value]));
    const qty = {};
    let left = fund;
    for (;;) {
      let pick = null;
      let most = 0;
      for (const r of a.rows) {
        const gap = (r.target / 100) * goal - value[r.id];
        if (r.price <= left && gap > most) {
          most = gap;
          pick = r;
        }
      }
      if (!pick) break;
      value[pick.id] += pick.price;
      qty[pick.id] = (qty[pick.id] ?? 0) + 1;
      left -= pick.price;
    }
    const rows = a.rows.filter((r) => qty[r.id]).map((r) => ({ id: r.id, qty: qty[r.id], cost: qty[r.id] * r.price, weightAfter: (value[r.id] / goal) * 100 }));
    return { rows, left };
  }

  function correlation(a, b) {
    const n = a.length;
    const ma = a.reduce((s, x) => s + x, 0) / n;
    const mb = b.reduce((s, x) => s + x, 0) / n;
    let c = 0;
    let va = 0;
    let vb = 0;
    for (let i = 0; i < n; i++) {
      c += (a[i] - ma) * (b[i] - mb);
      va += (a[i] - ma) ** 2;
      vb += (b[i] - mb) ** 2;
    }
    return c / Math.sqrt(va * vb);
  }

  // ------------------------------------------------------------------ fake account

  const PRICE = { QQQM: 250, SCHD: 28, SGOV: 100, GLDM: 60 };
  const TARGET = { QQQM: 50, SCHD: 25, SGOV: 15, GLDM: 10 };
  const LIMITS = { QQQM: 3, SCHD: 3, SGOV: 2, GLDM: 2 };
  const FX = 1380;

  function account(state) {
    const calm = state === 'calm';
    const shares = calm ? { QQQM: 72, SCHD: 310, SGOV: 50, GLDM: 57 } : { QQQM: 80, SCHD: 301, SGOV: 42, GLDM: 57 };
    const cash = state === 'plan' ? 1500 : 152;
    const holdingsValue = Object.keys(shares).reduce((s, k) => s + shares[k] * PRICE[k], 0);
    const total = holdingsValue + cash;
    const rows = Object.keys(shares).map((k) => {
      const value = shares[k] * PRICE[k];
      const weight = (value / total) * 100;
      const off = Math.abs(weight - TARGET[k]) > LIMITS[k];
      return { id: k, name: ASSETS[k].name, color: ASSETS[k].color, shares: shares[k], price: PRICE[k], value, weight, target: TARGET[k], limit: LIMITS[k], off };
    });
    const orders = calm
      ? []
      : [
          { id: 'QQQM', side: 'sell', qty: 6, price: PRICE.QQQM, kind: 'LOC' },
          { id: 'SGOV', side: 'buy', qty: 14, price: PRICE.SGOV, kind: 'LOC' },
        ];
    const after = rows.map((r) => {
      const o = orders.find((x) => x.id === r.id);
      const shares2 = r.shares + (o ? (o.side === 'sell' ? -o.qty : o.qty) : 0);
      return Object.assign({}, r, { sharesAfter: shares2, weightAfter: ((shares2 * r.price) / total) * 100 });
    });
    const sellUsd = orders.filter((o) => o.side === 'sell').reduce((s, o) => s + o.qty * o.price, 0);
    const buyUsd = orders.filter((o) => o.side === 'buy').reduce((s, o) => s + o.qty * o.price, 0);
    const fee = (sellUsd + buyUsd) * 0.001;
    const slippage = (sellUsd + buyUsd) * 0.0005;
    return { state, rows, after, orders, cash, total, totalKrw: total * FX, fx: FX, sellUsd, buyUsd, fee, slippage, shortUsd: Math.max(0, buyUsd + fee - cash), taxFifo: 54000, taxAvg: 41000 };
  }

  const accountCurve = (function () {
    const r = rng(77);
    const out = [];
    let v = 21000;
    for (let i = 0; i < 34; i++) {
      v = v * (1 + 0.012 + 0.03 * normal(r)) + 300;
      out.push(v);
    }
    const k = 35200 / out[out.length - 1];
    return out.map((x) => x * k);
  })();

  const accountMonths = accountCurve.map((_, i) => {
    const n = 2024 * 12 + 0 + i;
    return { y: Math.floor(n / 12), m: (n % 12) + 1, label: `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}` };
  });

  // ------------------------------------------------------------------ number words

  function krw(v) {
    const abs = Math.abs(v);
    const sign = v < 0 ? '−' : '';
    if (abs >= 1e8) {
      const eok = Math.floor(abs / 1e8);
      const man = Math.round((abs - eok * 1e8) / 1e4);
      return `${sign}${eok}억${man ? ` ${man.toLocaleString('ko-KR')}만` : ''}원`;
    }
    return `${sign}${Math.round(abs / 1e4).toLocaleString('ko-KR')}만원`;
  }
  const usd = (v) => `${v < 0 ? '−' : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
  const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`.replace('-', '−');
  function signedPct(v, d = 1) {
    const s = (Math.abs(v) * 100).toFixed(d);
    if (Number(s) === 0) return `${s}%`;
    return `${v > 0 ? '+' : '−'}${s}%`;
  }
  const signedPts = (v, d = 1) => {
    const s = Math.abs(v).toFixed(d);
    if (Number(s) === 0) return `${s}%p`;
    return `${v > 0 ? '+' : '−'}${s}%p`;
  };
  const direction = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
  function shortKrw(v) {
    if (Math.abs(v) >= 1e8) return `${Number((v / 1e8).toFixed(1))}억`;
    return `${Math.round(v / 1e4).toLocaleString('ko-KR')}만`;
  }

  // Adjacent weight-bar segments in this order pass the CVD check in both themes (dataviz validator, see README).
  const BAR_ORDER = ['SCHD', 'QQQM', 'GLDM', 'SGOV'];

  // Target-centred band meter: the shaded span is the allowed range, the bar is the target, the dot is today.
  function meter(row, opts) {
    const o = opts || {};
    const span = Math.max(row.limit * 2.6, Math.abs(row.weight - row.target) * 1.5, 1);
    const at = (w) => Math.max(1.5, Math.min(98.5, 50 + ((w - row.target) / span) * 50));
    const lo = at(row.target - row.limit);
    const hi = at(row.target + row.limit);
    const after = o.after != null ? `<i class="meter__after" style="left:${at(o.after).toFixed(1)}%"></i>` : '';
    return `<span class="meter" role="img" aria-label="${row.id} 현재 ${row.weight.toFixed(1)}%, 목표 ${row.target}%, 허용 ±${row.limit}%p${o.after != null ? `, 변경 후 ${o.after.toFixed(1)}%` : ''}"><i class="meter__band" style="left:${lo.toFixed(1)}%;width:${(hi - lo).toFixed(1)}%"></i><i class="meter__target"></i>${after}<i class="meter__now" style="left:${at(row.weight).toFixed(1)}%"></i></span>`;
  }

  // ------------------------------------------------------------------ charts

  const SVG = 'http://www.w3.org/2000/svg';
  function s(tag, attrs, parent, text) {
    const el = document.createElementNS(SVG, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (text != null) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }

  let uid = 0;

  // Redraw at the element's real width so type stays the same size at every breakpoint.
  function mount(el, draw) {
    const render = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight) || 200;
      if (w < 40) return;
      el.replaceChildren();
      const svg = s('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, class: 'mock-chart', role: 'img' }, el);
      draw(svg, w, h);
    };
    if (el._mockObserver) el._mockObserver.disconnect();
    el._mockObserver = new ResizeObserver(render);
    el._mockObserver.observe(el);
    render();
  }

  function niceTicks(lo, hi, n) {
    const step0 = (hi - lo) / n;
    const mag = Math.pow(10, Math.floor(Math.log10(step0 || 1)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= step0) ?? 10 * mag;
    const out = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-6; t += step) out.push(Number(t.toFixed(8)));
    return out;
  }

  function line(el, o) {
    mount(el, (svg, w, h) => {
      const left = o.yWidth ?? 52;
      const right = o.endLabels ? 56 : 8;
      const top = 8;
      const bottom = 20;
      const pw = w - left - right;
      const ph = h - top - bottom;
      const all = o.series.flatMap((x) => x.values.filter((v) => v != null));
      if (!all.length) return;
      const log = !!o.log;
      const tx = (v) => (log ? Math.log(Math.max(v, 1e-9)) : v);
      let lo = Math.min(...all.map(tx));
      let hi = Math.max(...all.map(tx));
      if (o.zero) hi = Math.max(hi, 0);
      if (lo === hi) hi = lo + 1;
      const pad = (hi - lo) * 0.04;
      lo -= pad;
      if (!o.zero) hi += pad;
      const n = o.months.length;
      const x = (i) => left + (i / Math.max(1, n - 1)) * pw;
      const y = (v) => top + (1 - (tx(v) - lo) / (hi - lo)) * ph;

      // Data-zone hatching: text in the chart says what it is, so it never relies on the pattern alone.
      if (o.zone && o.zone > 0) {
        const id = `hatch${++uid}`;
        const pat = s('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, s('defs', {}, svg));
        s('line', { x1: 0, y1: 0, x2: 0, y2: 6, style: 'stroke:var(--ch-hatch);stroke-width:2' }, pat);
        const zw = x(Math.min(o.zone, n - 1)) - left;
        s('rect', { x: left, y: top, width: zw, height: ph, fill: `url(#${id})` }, svg);
        if (zw > 76) s('text', { x: left + 6, y: top + 13, class: 'ch-note' }, svg, o.zoneLabel ?? '대체·합성 구간');
        s('line', { x1: left + zw, x2: left + zw, y1: top, y2: top + ph, style: 'stroke:var(--ch-axis);stroke-dasharray:2 3' }, svg);
      }

      const ticks = log
        ? (function () {
            const out = [];
            for (let e = 5; e < 11; e++) for (const m of [1, 2, 5]) out.push(m * 10 ** e);
            const shown = out.filter((v) => tx(v) >= lo && tx(v) <= hi);
            return shown.length > 5 ? shown.filter((_, i) => i % 2 === 0) : shown;
          })()
        : niceTicks(lo, hi, Math.max(3, Math.round(ph / 48)));
      for (const t of ticks) {
        s('line', { x1: left, x2: left + pw, y1: y(t), y2: y(t), class: 'ch-grid' }, svg);
        s('text', { x: left - 6, y: y(t) + 4, 'text-anchor': 'end', class: 'ch-tick' }, svg, (o.yFormat ?? String)(t));
      }

      const firstY = o.months[0].y;
      const lastY = o.months[n - 1].y;
      const span = lastY - firstY;
      const every = pw < 300 ? (span > 16 ? 10 : span > 6 ? 4 : 1) : pw < 620 ? (span > 16 ? 5 : span > 6 ? 2 : 1) : span > 16 ? 2 : 1;
      o.months.forEach((m, i) => {
        if (m.m === 1 && (m.y - (firstY % every === 0 ? firstY : firstY - (firstY % every))) % every === 0 && x(i) < left + pw - 18) {
          s('text', { x: x(i), y: h - 5, 'text-anchor': 'middle', class: 'ch-tick' }, svg, String(m.y));
        }
      });

      for (const sr of o.series) {
        let d = '';
        let pen = false;
        sr.values.forEach((v, i) => {
          if (v == null) {
            pen = false;
            return;
          }
          d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
          pen = true;
        });
        s('path', { d, fill: 'none', class: 'ch-line', style: `stroke:${sr.color};stroke-width:${sr.width ?? 2};${sr.dash ? `stroke-dasharray:${sr.dash};` : ''}` }, svg);
      }

      if (o.endLabels) {
        const placed = [];
        const labelled = o.series.filter((sr) => sr.label && sr.values[n - 1] != null).sort((a, b) => y(a.values[n - 1]) - y(b.values[n - 1]));
        for (const sr of labelled) {
          let ly = y(sr.values[n - 1]) + 4;
          for (const p of placed) if (Math.abs(ly - p) < 13) ly = p + 13;
          placed.push(ly);
          s('text', { x: left + pw + 5, y: ly, class: 'ch-end' }, svg, sr.label);
        }
      }

      // Tap or drag anywhere: a line marks the month and the readout above the chart names its values.
      const cursor = s('line', { y1: top, y2: top + ph, class: 'ch-cursor', visibility: 'hidden' }, svg);
      const dots = o.series.filter((sr) => !sr.dash).map((sr) => ({ sr, c: s('circle', { r: 4, class: 'ch-dot', style: `fill:${sr.color}`, visibility: 'hidden' }, svg) }));
      const hit = s('rect', { x: left, y: 0, width: pw, height: h, fill: 'transparent', tabindex: 0, class: 'ch-hit', role: 'slider', 'aria-label': '날짜별 값 보기', 'aria-valuemin': 0, 'aria-valuemax': n - 1, 'aria-valuenow': n - 1 }, svg);
      let current = n - 1;
      const show = (i) => {
        current = Math.max(0, Math.min(n - 1, i));
        cursor.setAttribute('x1', x(current));
        cursor.setAttribute('x2', x(current));
        cursor.setAttribute('visibility', 'visible');
        dots.forEach(({ sr, c }) => {
          const v = sr.values[current];
          if (v == null) return c.setAttribute('visibility', 'hidden');
          c.setAttribute('cx', x(current));
          c.setAttribute('cy', y(v));
          c.setAttribute('visibility', 'visible');
        });
        hit.setAttribute('aria-valuenow', current);
        if (o.onReadout) o.onReadout(current);
      };
      const fromEvent = (e) => {
        const box = svg.getBoundingClientRect();
        show(Math.round(((e.clientX - box.left - left) / pw) * (n - 1)));
      };
      hit.addEventListener('pointerdown', fromEvent);
      hit.addEventListener('pointermove', (e) => {
        if (e.buttons || e.pointerType === 'mouse') fromEvent(e);
      });
      hit.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          show(current + (e.key === 'ArrowRight' ? 1 : -1));
        }
      });
    });
  }

  // Up is red and down is blue (Korean convention); the sign is written in every readout, so colour is never alone.
  function bars(el, o) {
    mount(el, (svg, w, h) => {
      const left = 36;
      const top = 8;
      const bottom = 20;
      const pw = w - left - 6;
      const ph = h - top - bottom;
      const vals = o.items.map((i) => i.value);
      const hi = Math.max(0.05, ...vals);
      const lo = Math.min(-0.05, ...vals);
      const y = (v) => top + ((hi - v) / (hi - lo)) * ph;
      for (const t of niceTicks(lo, hi, 3)) {
        s('line', { x1: left, x2: left + pw, y1: y(t), y2: y(t), class: t === 0 ? 'ch-zero' : 'ch-grid' }, svg);
        s('text', { x: left - 5, y: y(t) + 4, 'text-anchor': 'end', class: 'ch-tick' }, svg, `${t > 0 ? '+' : t < 0 ? '−' : ''}${Math.abs(t * 100).toFixed(0)}`);
      }
      const n = o.items.length;
      const slot = pw / n;
      const bw = Math.max(2, Math.min(14, slot - 2));
      const every = slot < 12 ? 10 : slot < 22 ? 5 : 2;
      o.items.forEach((it, i) => {
        const cx = left + slot * i + slot / 2;
        const y0 = y(0);
        const y1 = y(it.value);
        s('rect', { x: cx - bw / 2, y: Math.min(y0, y1), width: bw, height: Math.max(1, Math.abs(y1 - y0)), rx: Math.min(2, bw / 2), style: `fill:var(--${direction(it.value)})` }, svg);
        if (Number(it.label) % every === 0) s('text', { x: cx, y: h - 5, 'text-anchor': 'middle', class: 'ch-tick' }, svg, it.label);
      });
      const hit = s('rect', { x: left, y: 0, width: pw, height: h, fill: 'transparent', class: 'ch-hit' }, svg);
      const pick = (e) => {
        const i = Math.floor((e.clientX - svg.getBoundingClientRect().left - left) / slot);
        if (o.items[i] && o.onReadout) o.onReadout(o.items[i]);
      };
      hit.addEventListener('pointerdown', pick);
      hit.addEventListener('pointermove', (e) => {
        if (e.buttons || e.pointerType === 'mouse') pick(e);
      });
    });
  }

  function heatmap(el, o) {
    mount(el, (svg, w, h) => {
      const left = 38;
      const top = 16;
      const cols = o.cols.length;
      const rows = o.rows.length;
      const cw = (w - left) / cols;
      const ch = (h - top) / rows;
      o.cols.forEach((c, i) => {
        if (cw > 14 || (i + 1) % 3 === 0) s('text', { x: left + cw * i + cw / 2, y: 11, 'text-anchor': 'middle', class: 'ch-tick' }, svg, c);
      });
      o.rows.forEach((r, ri) => {
        if (ch >= 13 || Number(r) % 5 === 0) s('text', { x: left - 5, y: top + ch * ri + ch / 2 + 4, 'text-anchor': 'end', class: 'ch-tick' }, svg, r);
        o.values[ri].forEach((v, ci) => {
          if (v == null) return;
          const t = Math.min(1, Math.abs(v) / (o.scale ?? 0.1));
          const mix = Math.round(16 + t * 84);
          s('rect', { x: left + cw * ci + 0.5, y: top + ch * ri + 0.5, width: Math.max(1, cw - 1), height: Math.max(1, ch - 1), rx: 1.5, style: `fill:color-mix(in srgb, var(--${direction(v)}) ${mix}%, var(--ch-cell))` }, svg);
        });
      });
      const hit = s('rect', { x: left, y: top, width: w - left, height: h - top, fill: 'transparent', class: 'ch-hit' }, svg);
      const pick = (e) => {
        const box = svg.getBoundingClientRect();
        const ri = Math.floor((e.clientY - box.top - top) / ch);
        const ci = Math.floor((e.clientX - box.left - left) / cw);
        const v = o.values[ri]?.[ci];
        if (v != null && o.onReadout) o.onReadout(o.rows[ri], o.cols[ci], v);
      };
      hit.addEventListener('pointerdown', pick);
      hit.addEventListener('pointermove', (e) => {
        if (e.buttons || e.pointerType === 'mouse') pick(e);
      });
    });
  }

  function scatter(el, o) {
    mount(el, (svg, w, h) => {
      const left = 40;
      const top = 10;
      const bottom = 30;
      const right = 14;
      const xs = o.points.map((p) => p.x);
      const ys = o.points.map((p) => p.y);
      const x0 = Math.min(...xs) * 0.8;
      const x1 = Math.max(...xs) * 1.12;
      const y0 = Math.min(...ys) * 0.8;
      const y1 = Math.max(...ys) * 1.12;
      const X = (v) => left + ((v - x0) / (x1 - x0)) * (w - left - right);
      const Y = (v) => top + (1 - (v - y0) / (y1 - y0)) * (h - top - bottom);
      for (const t of niceTicks(y0, y1, 3)) {
        s('line', { x1: left, x2: w - right, y1: Y(t), y2: Y(t), class: 'ch-grid' }, svg);
        s('text', { x: left - 5, y: Y(t) + 4, 'text-anchor': 'end', class: 'ch-tick' }, svg, `${(t * 100).toFixed(0)}%`);
      }
      for (const t of niceTicks(x0, x1, 3)) s('text', { x: X(t), y: h - 15, 'text-anchor': 'middle', class: 'ch-tick' }, svg, `${(t * 100).toFixed(0)}%`);
      s('text', { x: w - right, y: h - 2, 'text-anchor': 'end', class: 'ch-note' }, svg, '변동성');
      s('text', { x: left, y: h - 2, class: 'ch-note' }, svg, '세로: 연 수익률');
      o.points.forEach((p) => {
        s('circle', { cx: X(p.x), cy: Y(p.y), r: 6, class: 'ch-point', style: `fill:${p.color}` }, svg);
        const after = X(p.x) < w * 0.62;
        s('text', { x: X(p.x) + (after ? 10 : -10), y: Y(p.y) + 4, 'text-anchor': after ? 'start' : 'end', class: 'ch-end' }, svg, p.label);
      });
    });
  }

  function stacked(el, o) {
    mount(el, (svg, w, h) => {
      const left = 36;
      const top = 6;
      const bottom = 20;
      const pw = w - left - 6;
      const ph = h - top - bottom;
      const n = o.months.length;
      const x = (i) => left + (i / (n - 1)) * pw;
      const y = (v) => top + (1 - v) * ph;
      const step = Math.max(1, Math.round(n / Math.min(pw / 3, n)));
      const idx = [];
      for (let i = 0; i < n; i += step) idx.push(i);
      if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
      for (const t of [0, 0.5, 1]) {
        s('text', { x: left - 5, y: y(t) + 4, 'text-anchor': 'end', class: 'ch-tick' }, svg, `${t * 100}%`);
      }
      const base = idx.map(() => 0);
      o.keys.forEach((k, ki) => {
        const upper = idx.map((i, j) => base[j] + o.mix[i][ki]);
        let d = `M${x(idx[0])} ${y(base[0])}`;
        idx.forEach((i, j) => (d += `L${x(i).toFixed(1)} ${y(upper[j]).toFixed(1)}`));
        for (let j = idx.length - 1; j >= 0; j--) d += `L${x(idx[j]).toFixed(1)} ${y(base[j]).toFixed(1)}`;
        s('path', { d: `${d}Z`, class: 'ch-area', style: `fill:var(--a-${o.colors[ki]})` }, svg);
        idx.forEach((_, j) => (base[j] = upper[j]));
      });
      const every = pw < 300 ? 10 : 5;
      o.months.forEach((m, i) => {
        if (m.m === 1 && m.y % every === 0) s('text', { x: x(i), y: h - 5, 'text-anchor': 'middle', class: 'ch-tick' }, svg, String(m.y));
      });
    });
  }

  // ------------------------------------------------------------------ page plumbing shared by both mocks

  // State lives in memory first. The app's file preview opens pages as data: URLs, and index.html loads them as
  // srcdoc frames: there location.hash is empty and history.replaceState throws, and the page must still work.
  let hashState = window.MOCK_HASH ?? location.hash.slice(1);
  function readHash() {
    return Object.fromEntries(new URLSearchParams(hashState));
  }
  function writeHash(patch) {
    hashState = new URLSearchParams(Object.assign(readHash(), patch)).toString();
    try {
      history.replaceState(null, '', `#${hashState}`);
    } catch (_) {
      // The address bar just doesn't follow along.
    }
  }

  // The theme lives on <html>, and the stored choice is only a convenience, so private windows still render.
  function initTheme() {
    let saved = readHash().theme;
    if (!saved) {
      try {
        saved = localStorage.getItem('mock-theme');
      } catch (_) {
        saved = null;
      }
    }
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
    return {
      toggle() {
        const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
        const next = dark ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem('mock-theme', next);
        } catch (_) {
          // Without storage the choice just lasts until reload.
        }
        return next;
      },
    };
  }

  return { ASSETS, REBALANCE, MONTHS, months, returns, simulate, actualStart, actualShare, correlation, spread, normalize, fundPlan, account, accountCurve, accountMonths, TARGET, LIMITS, krw, usd, pct, signedPct, signedPts, direction, shortKrw, BAR_ORDER, meter, line, bars, heatmap, scatter, stacked, readHash, writeHash, initTheme };
})();
