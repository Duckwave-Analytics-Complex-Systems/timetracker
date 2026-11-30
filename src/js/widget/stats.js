// The Today strip (Projects tab) and the Stats tab.
import { niceScale } from '../core/charts.js';
import { addDays, dayKey, escapeHtml, fmtDate, fmtHM, fmtTime, startOfToday } from '../core/format.js';
import { addMoney, fmtTotal, moneyOf, newTotal } from '../core/money.js';
import { HEATMAP_RANGES, HEAT_OPACITY, LEVELS, histogramTop, hourHeatmap, hourLabel, level, withOpenSession } from '../core/heatmap.js';
import { bill, liveAdditions } from '../core/model.js';
import { inWorkspace } from '../core/orgs.js';
import { can } from '../core/plan.js';
import { lockedHtml, onLockClick, openPremium, proBadge } from '../core/premium-ui.js';
import { colorVar, slotOf } from './colors.js';
import { state } from './store.js';

const RANGE_STORAGE_KEY = 'timetrack:stats-range';
const SCOPE_STORAGE_KEY = 'timetrack:stats-scope';
const HEAT_STORAGE_KEY = 'timetrack:heatmap-range';
const GAP = 2; // px of surface between stacked segments
const RANGES = {
  '1d': { n: 1, span: 1, label: 'today', title: 'Hours today' },
  '7d': { n: 7, span: 1, label: 'last 7 days', title: 'Hours per day' },
  '30d': { n: 30, span: 1, label: 'last 30 days', title: 'Hours per day', feature: 'stats.longRanges' },
  '12w': { n: 12, span: 7, label: 'last 12 weeks', title: 'Hours per week', feature: 'stats.longRanges' },
};
/** A range the plan has, else the longest free one (the one picked is kept for when it's unlocked). */
const rangeShown = () => (can(state.plan, RANGES[statsRange].feature) ? statsRange : '7d');

const $ = (id) => document.getElementById(id);
const chartHost = $('chartHost');
const chartWrap = $('chartWrap');
const tipEl = $('chartTip');
const rangeSeg = $('rangeSeg');
const scopeSeg = $('scopeSeg');
const heatSeg = $('heatSeg');

let statsRange = localStorage.getItem(RANGE_STORAGE_KEY);
if (!RANGES[statsRange]) statsRange = '1d';
// 'mine' = projects that aren't shared; 'all' = everything, shared ones included.
let statsScope = localStorage.getItem(SCOPE_STORAGE_KEY);
if (statsScope !== 'mine' && statsScope !== 'all') statsScope = 'mine';
let heatRange = localStorage.getItem(HEAT_STORAGE_KEY);
if (!HEATMAP_RANGES[heatRange]) heatRange = '7d';
let selectedKey = null; // selected chart column (null = the newest one)
let currentBuckets = [];
const expandedDays = new Set(); // Per day rows opened to show their projects (bucket keys)

/** True while the pointer is over the chart: redraws would drop the tooltip. */
export let chartHover = false;
export function resetChartHover() { chartHover = false; }
export function resetSelection() { selectedKey = null; }

// ---------------------------------------------------------------- data assembly

/** Per-day seconds by project. `keep(pid)` limits which projects count. */
function dayMap(keep = () => true) {
  const map = new Map(); // day -> Map(project_id -> seconds)
  const add = (day, pid, s) => {
    if (!(s > 0) || !keep(pid)) return;
    let m = map.get(day);
    if (!m) { m = new Map(); map.set(day, m); }
    m.set(pid, (m.get(pid) || 0) + s);
  };
  for (const r of state.dailyRows) add(r.day, r.project_id, r.seconds);
  for (const [d, pid, s] of liveAdditions(state.projects)) add(d, pid, s);
  return map;
}

/** Per-project entries sorted by time desc (each with its project record). */
function rowsFor(per) {
  const rows = [];
  for (const [pid, secs] of per) {
    const p = state.projects.find((x) => x.id === pid);
    if (p && secs > 0) rows.push({ pid, p, secs });
  }
  return rows.sort((a, b) => b.secs - a.secs);
}

/** Chart segments in fixed slot order; projects without a slot fold into "Other". */
function segmentsFor(per) {
  const known = [];
  const other = { pid: 'other', name: 'Other', secs: 0, color: 'var(--cat-other)', slot: 99 };
  for (const { pid, p, secs } of rowsFor(per)) {
    const slot = slotOf(pid);
    if (slot == null) other.secs += secs;
    else known.push({ pid, name: p.name, secs, color: `var(--cat-${slot + 1})`, slot });
  }
  known.sort((a, b) => a.slot - b.slot);
  if (other.secs > 0) known.push(other);
  return known;
}

// ---------------------------------------------------------------- Today strip

/** Today's hours in the workspace shown (Personal or an organization). */
export function renderToday() {
  const here = new Set(state.projects.filter((p) => inWorkspace(p, state.workspace)).map((p) => p.id));
  const per = dayMap((pid) => here.has(pid)).get(dayKey(new Date())) || new Map();
  const rows = rowsFor(per);
  $('todayTotal').textContent = fmtHM(rows.reduce((a, r) => a + r.secs, 0));

  const segs = segmentsFor(per);
  $('todayBar').innerHTML = segs.length
    ? segs.map((g) => `<span class="today-seg" style="flex:${g.secs};background:${g.color}" title="${escapeHtml(g.name)} · ${fmtHM(g.secs)}"></span>`).join('')
    : '<span class="today-seg empty" style="flex:1"></span>';

  const legend = $('todayLegend');
  if (!rows.length) {
    legend.innerHTML = '<span>Nothing tracked yet today</span>';
    return;
  }
  const chip = (r) => `<span class="chip"><i style="background:${colorVar(r.pid)}"></i><span class="chip-name">${escapeHtml(r.p.name)}</span><span class="chip-time">${fmtHM(r.secs)}</span></span>`;
  const more = rows.length > 4 ? `<span class="chip"><span class="chip-time">+${rows.length - 4} more</span></span>` : '';
  legend.innerHTML = rows.slice(0, 4).map(chip).join('') + more;
}

// ---------------------------------------------------------------- Stats

/** The Stats scope as a project filter. */
function scopeFilter() {
  if (statsScope === 'all') return () => true;
  const shared = new Set(state.projects.filter((p) => p.shared).map((p) => p.id));
  return (pid) => !shared.has(pid);
}

function buildBuckets(map, cfg) {
  const t0 = startOfToday();
  const buckets = [];
  for (let i = 0; i < cfg.n; i++) {
    const end = addDays(t0, -(cfg.n - 1 - i) * cfg.span);
    const start = addDays(end, -(cfg.span - 1));
    const per = new Map();
    let total = 0;
    for (let k = 0; k < cfg.span; k++) {
      const m = map.get(dayKey(addDays(start, k)));
      if (!m) continue;
      for (const [pid, s] of m) { per.set(pid, (per.get(pid) || 0) + s); total += s; }
    }
    buckets.push({ key: dayKey(start), start, end, span: cfg.span, per, total });
  }
  return buckets;
}

function computeStats(map, cfg) {
  const first = addDays(startOfToday(), -(cfg.n * cfg.span - 1));
  const perProject = new Map();
  let total = 0, active = 0, best = { secs: 0, day: null };
  for (let i = 0; i < cfg.n * cfg.span; i++) {
    const d = addDays(first, i);
    const m = map.get(dayKey(d));
    if (!m) continue;
    let dayTotal = 0;
    for (const [pid, s] of m) { dayTotal += s; perProject.set(pid, (perProject.get(pid) || 0) + s); }
    if (dayTotal > 0) {
      active++; total += dayTotal;
      if (dayTotal > best.secs) best = { secs: dayTotal, day: d };
    }
  }
  // Per currency: projects of an organization may bill in its currency.
  const billed = newTotal();
  let anyRate = false;
  for (const { p, secs } of rowsFor(perProject)) {
    if (p.hourly_rate > 0) { addMoney(billed, p, bill(p, secs)); anyRate = true; }
  }
  return { total, active, best, perProject, billed, anyRate };
}

function bucketTitle(b, forDetail) {
  if (b.span === 1) {
    const today = startOfToday();
    if (forDetail && b.key === dayKey(today)) return 'Today';
    if (forDetail && b.key === dayKey(addDays(today, -1))) return 'Yesterday';
    return fmtDate(b.start, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  const o = { month: 'short', day: 'numeric' };
  return `${fmtDate(b.start, o)} – ${fmtDate(b.end, o)}`;
}

function chartSvg(buckets, cfg) {
  const W = 340, H = 176, L = 30, R = 6, T = 16, B = 22;
  const plotW = W - L - R, plotH = H - T - B;
  const maxH = Math.max(0, ...buckets.map((b) => b.total)) / 3600;
  if (maxH === 0) return '<div class="chart-empty">No time tracked in this period yet.</div>';

  const { step, top } = niceScale(maxH);
  const yOf = (h) => T + plotH - (h / top) * plotH;
  const n = buckets.length;
  const slot = plotW / n;
  const bw = Math.min(24, Math.max(4, slot * 0.68));
  const nTicks = Math.round(top / step);
  const n1 = (v) => Math.round(v * 100) / 100;

  let s = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(cfg.title)}, ${cfg.label}">`;
  for (let k = 0; k <= nTicks; k++) {
    const v = k * step, y = yOf(v);
    s += `<line class="${k === 0 ? 'axis' : 'grid'}" x1="${L}" x2="${W - R}" y1="${n1(y)}" y2="${n1(y)}"/>`;
    s += `<text x="${L - 5}" y="${n1(y + 3)}" text-anchor="end">${v}h</text>`;
  }

  buckets.forEach((b, i) => {
    const cx = L + slot * (i + 0.5);
    const x = cx - bw / 2;
    const sel = b.key === selectedKey;
    if (sel) s += `<rect class="sel-plate" x="${n1(cx - slot / 2)}" y="${T - 4}" width="${n1(slot)}" height="${plotH + 4}" rx="6"/>`;

    const segs = segmentsFor(b.per);
    let yBase = yOf(0);
    segs.forEach((g, k) => {
      const h = Math.max(1.5, (g.secs / 3600 / top) * plotH);
      const yTop = yBase - h;
      const visH = k === 0 ? h : Math.max(1, h - GAP); // surface gap under every non-bottom segment
      if (k === segs.length - 1) {
        const r = Math.min(4, bw / 2, visH); // rounded data-end, square at the baseline
        s += `<path style="fill:${g.color}" d="M${n1(x)},${n1(yTop + visH)} V${n1(yTop + r)} Q${n1(x)},${n1(yTop)} ${n1(x + r)},${n1(yTop)} H${n1(x + bw - r)} Q${n1(x + bw)},${n1(yTop)} ${n1(x + bw)},${n1(yTop + r)} V${n1(yTop + visH)} Z"/>`;
      } else {
        s += `<rect style="fill:${g.color}" x="${n1(x)}" y="${n1(yTop)}" width="${n1(bw)}" height="${n1(visH)}"/>`;
      }
      yBase = yTop;
    });

    if (sel && b.total > 0) {
      const lx = Math.max(L + 22, Math.min(cx, W - R - 22));
      s += `<text class="cap-label" x="${n1(lx)}" y="${n1(yBase - 4)}" text-anchor="middle">${fmtHM(b.total)}</text>`;
    }

    const labelled = cfg.span === 7 ? (n - 1 - i) % 3 === 0 : cfg.n === 30 ? (n - 1 - i) % 7 === 0 : true;
    if (labelled) {
      const txt = cfg.span === 7 || cfg.n === 30 ? fmtDate(b.start, { month: 'short', day: 'numeric' })
        : i === n - 1 ? 'Today' : fmtDate(b.start, { weekday: 'short' });
      s += `<text class="xtick${sel ? ' sel' : ''}" x="${n1(cx)}" y="${H - 6}" text-anchor="middle">${escapeHtml(txt)}</text>`;
    }
  });

  // Hit targets last so they sit on top; wider than the bars themselves.
  buckets.forEach((b, i) => {
    const cx = L + slot * (i + 0.5);
    s += `<rect class="hit" data-i="${i}" tabindex="0" role="button" aria-label="${escapeHtml(bucketTitle(b))}: ${fmtHM(b.total)}" x="${n1(cx - slot / 2)}" y="${T - 4}" width="${n1(slot)}" height="${plotH + B + 4}"/>`;
  });
  return s + '</svg>';
}

function meterRows(host, rows, emptyMsg) {
  if (!rows.length) { host.innerHTML = `<div class="meter-empty">${emptyMsg}</div>`; return; }
  const max = rows[0].secs;
  host.innerHTML = rows.map((r) => {
    const billTxt = r.p.hourly_rate > 0 ? ` · <span class="bill">${moneyOf(r.p, bill(r.p, r.secs))}</span>` : '';
    return `<div class="meter"><div class="meter-top"><i style="background:${colorVar(r.pid)}"></i><span class="meter-name">${escapeHtml(r.p.name)}</span><span class="meter-val">${fmtHM(r.secs)}${billTxt}</span></div><div class="meter-track"><div class="meter-fill" style="width:${((r.secs / max) * 100).toFixed(1)}%;background:${colorVar(r.pid)}"></div></div></div>`;
  }).join('');
}

/** Per day (or per week): newest first, one stacked bar each; clicking opens its projects. */
function perDayRows(host, buckets, cfg) {
  // Short ranges list every day; longer ones only those with time on them.
  const shown = [...buckets].reverse().filter((b) => cfg.n <= 7 || b.total > 0);
  if (!shown.length) { host.innerHTML = `<div class="meter-empty">No time tracked in the ${cfg.label}.</div>`; return; }
  const max = Math.max(1, ...shown.map((b) => b.total));
  // Keep keyboard focus across the periodic redraw.
  const focusedKey = host.contains(document.activeElement) ? document.activeElement.dataset.key : null;

  host.innerHTML = shown.map((b) => {
    const t = b.total;
    const open = t > 0 && expandedDays.has(b.key);
    const segs = segmentsFor(b.per);
    const bar = t > 0
      ? `<div class="perday-bar" style="width:${Math.max(2, (t / max) * 100).toFixed(1)}%">${segs.map((g) => `<span style="flex:${g.secs};background:${g.color}" title="${escapeHtml(g.name)} · ${fmtHM(g.secs)}"></span>`).join('')}</div>`
      : '<div class="perday-bar empty" style="width:2%"></div>';
    const chev = t > 0 ? `<span class="perday-chev" aria-hidden="true">${open ? '▾' : '›'}</span>` : '';
    let detail = '';
    if (open) {
      const rows = rowsFor(b.per);
      const billed = rows.reduce((total, r) => (r.p.hourly_rate > 0 ? addMoney(total, r.p, bill(r.p, r.secs)) : total), newTotal());
      detail = `<div class="perday-detail" id="perday-${b.key}">` +
        rows.map((r) => `<div class="perday-item"><i style="background:${colorVar(r.pid)}"></i><span class="n">${escapeHtml(r.p.name)}</span><span class="pct">${Math.round((r.secs / t) * 100)}%</span><span class="t">${fmtHM(r.secs)}</span></div>`).join('') +
        (rows.some((r) => r.p.hourly_rate > 0) ? `<div class="perday-bill">Billed <span class="bill">${fmtTotal(billed)}</span></div>` : '') +
        '</div>';
    }
    const aria = t > 0
      ? `aria-expanded="${open}" aria-controls="perday-${b.key}"`
      : 'aria-disabled="true"';
    return `<div class="perday"><button type="button" class="perday-btn" data-key="${b.key}" ${aria} title="${t > 0 ? 'Show the projects tracked' : ''}">` +
      `<span class="perday-top"><span>${escapeHtml(bucketTitle(b, true))}</span><span class="perday-val">${t > 0 ? fmtHM(t) : '0m'}${chev}</span></span>${bar}</button>${detail}</div>`;
  }).join('');

  if (focusedKey) host.querySelector(`.perday-btn[data-key="${focusedKey}"]`)?.focus();
}

/** One heatmap square: the accent colour, fainter for less time; level 0 (nothing tracked) uses the empty colour from CSS. */
const heatCell = (lv, attrs = '') => `<i${lv ? ` style="background:var(--accent-running);opacity:${HEAT_OPACITY[lv]}"` : ''} ${attrs}></i>`;

/** Active hours: when in the day time was tracked (js/core/heatmap.js). */
function renderHeatmap(keep) {
  const locked = !can(state.plan, 'stats.heatmap');
  heatSeg.classList.toggle('hidden', locked);
  if (locked) {
    $('heatPeak').textContent = '';
    $('heatHost').innerHTML = lockedHtml('stats.heatmap');
    return;
  }
  const now = Date.now();
  const running = state.projects.find((p) => p.is_running && p.run_started_at);
  const hm = hourHeatmap(withOpenSession(state.spans, state.projects, now), heatRange, { now, keep });
  heatSeg.querySelectorAll('button').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.heat === heatRange)));

  const span = (h) => `${hourLabel(h)}–${hourLabel((h + 1) % 24)}`;
  $('heatPeak').textContent = hm.peakHour != null ? `Most active ${span(hm.peakHour)}` : '';
  const host = $('heatHost');
  if (!hm.total) { host.innerHTML = `<div class="meter-empty">No time tracked in the ${hm.cfg.title}.</div>`; return; }

  const perDay = hm.cfg.by === 'day';
  const cell = (row, secs, h) => {
    const tip = `${row.label} ${span(h)} · ${secs > 0 ? fmtHM(secs) : 'nothing'}${perDay ? '' : ` in the ${hm.cfg.title}`}`;
    return heatCell(level(secs, hm.scale), `title="${escapeHtml(tip)}"`);
  };
  const rows = hm.rows.map((r) =>
    `<div class="heat-row"><span class="heat-label">${escapeHtml(r.label)}</span><div class="heat-cells">${r.cells.map((v, h) => cell(r, v, h)).join('')}</div></div>`).join('');
  // Histogram: hours tracked in each hour of the day over the period, same columns as the grid.
  const top = histogramTop(Math.max(...hm.perHour) / 3600);
  const hrs = (v) => `${Math.round(v * 100) / 100}h`;
  const bars = hm.perHour.map((secs, h) => {
    const pct = Math.min(100, (secs / 3600 / top) * 100);
    return `<b class="${h === hm.peakHour ? 'peak' : ''}" style="height:${secs > 0 ? Math.max(2, pct).toFixed(1) : 0}%" title="${escapeHtml(`${span(h)} · ${fmtHM(secs)}${hm.cfg.days > 1 ? ` in the ${hm.cfg.title}` : ''}`)}"></b>`;
  }).join('');
  const hist = `<div class="heat-row heat-hist"><span class="heat-label heat-yaxis" aria-hidden="true"><span>${hrs(top)}</span><span>${hrs(top / 2)}</span><span>0</span></span><div class="heat-cells heat-bars">${bars}</div></div>`;
  const axis = `<div class="heat-row heat-axis" aria-hidden="true"><span class="heat-label"></span><div class="heat-cells">${[0, 6, 12, 18].map((h) => `<span>${hourLabel(h).slice(0, 2)}</span>`).join('')}</div></div>`;
  const legend = `<div class="heat-legend" aria-hidden="true">${perDay ? 'Share of each hour tracked' : 'Total per weekday and hour'}<span class="heat-scale">Less${Array.from({ length: LEVELS + 1 }, (_, i) => heatCell(i)).join('')}More</span></div>`;

  // One day: list the sessions too, so the exact times are readable.
  let list = '';
  if (heatRange === '1d') {
    list = '<div class="heat-sessions">' + hm.sessions.map((x) => {
      const p = state.projects.find((q) => q.id === x.project_id);
      const open = running && running.id === x.project_id && x.start === running.run_started_at;
      return `<div class="perday-item"><i style="background:${colorVar(x.project_id)}"></i><span class="t">${fmtTime(x.start)} – ${open ? 'now' : fmtTime(x.end)}</span><span class="n">${escapeHtml(p?.name ?? '')}</span><span class="pct">${fmtHM((x.end - x.start) / 1000)}</span></div>`;
    }).join('') + '</div>';
  }

  const label = `Active hours, ${hm.cfg.title}${hm.peakHour != null ? `; most active ${span(hm.peakHour)}` : ''}`;
  host.innerHTML = `<div class="heat-grid" role="img" aria-label="${escapeHtml(label)}">${rows}${hist}${axis}</div>${legend}${list}`;
}

export function renderStats() {
  const shown = rangeShown();
  const cfg = RANGES[shown];
  const map = dayMap(scopeFilter());
  const buckets = buildBuckets(map, cfg);
  currentBuckets = buckets;
  if (!buckets.some((b) => b.key === selectedKey)) selectedKey = buckets[buckets.length - 1].key;
  const sel = buckets.find((b) => b.key === selectedKey);
  const st = computeStats(map, cfg);

  scopeSeg.querySelectorAll('button').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.scope === statsScope)));
  rangeSeg.querySelectorAll('button').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.range === shown));
    const locked = !can(state.plan, RANGES[btn.dataset.range].feature);
    if (!btn.dataset.text) btn.dataset.text = btn.textContent;
    btn.innerHTML = escapeHtml(btn.dataset.text) + (locked ? proBadge() : '');
  });

  $('tileTotal').textContent = fmtHM(st.total);
  $('tileTotalSub').textContent = cfg.label;
  $('tileAvg').textContent = st.active ? fmtHM(st.total / st.active) : '—';
  $('tileAvgSub').textContent = st.active ? `${st.active} active day${st.active === 1 ? '' : 's'}` : 'no activity';
  $('tileBest').textContent = st.best.day ? fmtHM(st.best.secs) : '—';
  $('tileBestSub').textContent = st.best.day ? fmtDate(st.best.day, { weekday: 'short', month: 'short', day: 'numeric' }) : '';
  $('tileBill').textContent = st.anyRate ? fmtTotal(st.billed) : '—';
  $('tileBillSub').textContent = st.anyRate ? 'at current rates' : 'no hourly rates set';

  // chart + legend (a legend only when there are 2+ series)
  $('chartTitle').textContent = cfg.title;
  const legendSegs = segmentsFor(st.perProject);
  $('chartLegend').innerHTML = legendSegs.length > 1
    ? legendSegs.map((g) => `<span class="chip"><i style="background:${g.color}"></i><span class="chip-name">${escapeHtml(g.name)}</span></span>`).join('')
    : '';
  chartHost.innerHTML = chartSvg(buckets, cfg);
  tipEl.classList.add('hidden');

  $('dayTitle').textContent = bucketTitle(sel, true);
  $('dayTotal').textContent = sel.total > 0 ? fmtHM(sel.total) : '';
  meterRows($('dayRows'), rowsFor(sel.per), 'No time tracked in this period.');

  $('projTotal').textContent = st.total > 0 ? fmtHM(st.total) : '';
  meterRows($('projRows'), rowsFor(st.perProject), `No time tracked in the ${cfg.label}.`);

  $('perDayTitle').textContent = cfg.span === 7 ? 'Per week' : 'Per day';
  perDayRows($('perDayRows'), buckets, cfg);
  renderHeatmap(scopeFilter());

  // screen-reader table view
  $('statsTable').innerHTML =
    `<caption>${escapeHtml(cfg.title)}, ${cfg.label}</caption><thead><tr><th>Period</th><th>Total</th><th>By project</th></tr></thead><tbody>` +
    buckets.map((b) => `<tr><td>${escapeHtml(bucketTitle(b))}</td><td>${fmtHM(b.total)}</td><td>${rowsFor(b.per).map((r) => `${escapeHtml(r.p.name)} ${fmtHM(r.secs)}`).join(', ')}</td></tr>`).join('') +
    '</tbody>';
}

// ---------------------------------------------------------------- chart interaction

function showTip(i, hit) {
  const b = currentBuckets[i];
  if (!b) return;
  const rows = rowsFor(b.per);
  tipEl.innerHTML =
    `<div class="tip-title">${escapeHtml(bucketTitle(b))}</div>` +
    `<div class="tip-total">${b.total > 0 ? fmtHM(b.total) : 'No time tracked'}</div>` +
    rows.slice(0, 5).map((r) => `<div class="tip-row"><i style="background:${colorVar(r.pid)}"></i><span class="n">${escapeHtml(r.p.name)}</span><span class="t">${fmtHM(r.secs)}</span></div>`).join('') +
    (rows.length > 5 ? `<div class="tip-row"><span class="n">+${rows.length - 5} more</span></div>` : '');
  tipEl.classList.remove('hidden');
  const wr = chartWrap.getBoundingClientRect();
  const hr = hit.getBoundingClientRect();
  const tw = tipEl.offsetWidth;
  let left = hr.left - wr.left + hr.width + 6;
  if (left + tw > wr.width) left = hr.left - wr.left - tw - 6;
  tipEl.style.left = `${Math.max(0, Math.min(left, wr.width - tw))}px`;
}
const hideTip = () => tipEl.classList.add('hidden');
const hitOf = (e) => e.target.closest && e.target.closest('.hit');

function selectBucket(i) {
  const b = currentBuckets[i];
  if (!b) return;
  selectedKey = b.key;
  renderStats();
}

chartHost.addEventListener('pointerenter', () => { chartHover = true; });
chartHost.addEventListener('pointerleave', () => { chartHover = false; hideTip(); });
chartHost.addEventListener('pointermove', (e) => {
  const hit = hitOf(e);
  if (hit) showTip(Number(hit.dataset.i), hit); else hideTip();
});
chartHost.addEventListener('click', (e) => {
  const hit = hitOf(e);
  if (hit) selectBucket(Number(hit.dataset.i));
});
chartHost.addEventListener('keydown', (e) => {
  const hit = hitOf(e);
  if (hit && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectBucket(Number(hit.dataset.i)); }
});
chartHost.addEventListener('focusin', (e) => {
  const hit = hitOf(e);
  if (hit) showTip(Number(hit.dataset.i), hit);
});
chartHost.addEventListener('focusout', hideTip);

$('perDayRows').addEventListener('click', (e) => {
  const btn = e.target.closest('.perday-btn');
  if (!btn || btn.getAttribute('aria-disabled') === 'true') return;
  const key = btn.dataset.key;
  if (expandedDays.has(key)) expandedDays.delete(key); else expandedDays.add(key);
  renderStats();
});

heatSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-heat]');
  if (!btn) return;
  heatRange = btn.dataset.heat;
  try { localStorage.setItem(HEAT_STORAGE_KEY, heatRange); } catch { /* ignore */ }
  renderStats();
});

rangeSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-range]');
  if (!btn) return;
  const feature = RANGES[btn.dataset.range].feature;
  if (!can(state.plan, feature)) return openPremium(state.plan, feature);
  statsRange = btn.dataset.range;
  try { localStorage.setItem(RANGE_STORAGE_KEY, statsRange); } catch { /* ignore */ }
  selectedKey = null;
  renderStats();
});

onLockClick($('heatHost'), () => state.plan);

scopeSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-scope]');
  if (!btn) return;
  statsScope = btn.dataset.scope;
  try { localStorage.setItem(SCOPE_STORAGE_KEY, statsScope); } catch { /* ignore */ }
  renderStats();
});
