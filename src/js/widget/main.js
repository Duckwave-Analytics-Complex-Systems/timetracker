// Entry point of the main widget window (index.html).
//
// Data flow: the backend owns all data. `refresh()` (store.js) reloads it and
// redraws. It runs after our own actions and whenever the backend emits
// `data-changed` (e.g. a project window started a timer). The 1 s tick only
// redraws; nothing is saved from here.
import { api, onDataChanged } from '../core/api.js';
import { escapeHtml, fmtHM, fmtTime } from '../core/format.js';
import { setupTitlebar } from '../core/titlebar.js';
import { useSharedTheme } from '../core/theme.js';
import { renderArchive } from './archive.js';
import { ensureColorSlots } from './colors.js';
import { renderOrgStats } from './org-stats.js';
import { renderWorkspace } from './orgs.js';
import { checkInvites } from './sessions.js';
import { renderProjects } from './projects.js';
import { initCloud, refreshCloud } from './cloud.js';
import { initSettings } from './settings.js';
import { chartHover, renderStats, renderToday, resetChartHover, resetSelection } from './stats.js';
import { onRefresh, refresh, state } from './store.js';
import { initUpdates } from './updates.js';
import { openChooseProjects, openPremium } from '../core/premium-ui.js';

const TICK_MS = 1000;
const WAKE_GAP_MS = 5000; // our own tick was late by this much: we were probably asleep

const $ = (id) => document.getElementById(id);
let currentView = 'projects';

// ---------------------------------------------------------------- rendering

function renderAll() {
  renderWorkspace();
  renderProjects();
  renderToday();
  if (currentView === 'stats' && !chartHover) renderStats();
  if (currentView === 'stats') renderOrgStats();
  if (currentView === 'archive') renderArchive();
}

// ---------------------------------------------------------------- plan

function renderPlan() {
  const { tier, trialDaysLeft } = state.plan;
  const el = $('planState');
  el.textContent = tier === 'premium' ? 'Premium' : tier === 'trial' ? `Trial · ${trialDaysLeft}d` : 'Free';
  el.className = `cloud-state${tier === 'free' ? '' : ' on'}`;
}
$('planBtn').addEventListener('click', () => {
  $('settingsPanel').classList.add('hidden');
  openPremium(state.plan);
});

// The trial just ended with more projects than the free plan keeps: ask once per run.
let choiceAsked = false;
function askForChoice() {
  if (choiceAsked || !state.plan.needsChoice || document.querySelector('dialog[open]')) return;
  choiceAsked = true;
  openChooseProjects(state.plan, state.projects, refresh);
}

onRefresh(() => {
  ensureColorSlots(state.projects);
  renderAll();
  renderPlan();
  checkInvites();
  askForChoice();
});

// ---------------------------------------------------------------- tabs

function setView(name) {
  currentView = name;
  resetChartHover(); // pointerleave doesn't fire when the chart is hidden under the pointer
  for (const view of ['projects', 'stats', 'archive']) {
    $(`view${view[0].toUpperCase()}${view.slice(1)}`).classList.toggle('hidden', name !== view);
  }
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === name)));
  if (name === 'stats') {
    resetSelection(); // open on today
    renderStats();
    renderOrgStats();
  }
  if (name === 'archive') renderArchive();
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setView(t.dataset.view)));
$('todayStrip').addEventListener('click', () => setView('stats'));
$('todayStrip').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setView('stats'); }
});

// ---------------------------------------------------------------- notices

const noticeEl = $('notice');
let noticeTimer = null;

/** Shows a dismissible message above the list. `ms` = auto-hide delay (0 = stay). */
function showNotice(html, ms = 0) {
  clearTimeout(noticeTimer);
  $('noticeText').innerHTML = html;
  noticeEl.classList.remove('hidden');
  if (ms) noticeTimer = setTimeout(() => noticeEl.classList.add('hidden'), ms);
}
$('noticeClose').addEventListener('click', () => noticeEl.classList.add('hidden'));

async function showRecoveredRuns() {
  const runs = await api.takeRecoveredRuns();
  if (!runs.length) return;
  const lines = runs.map((r) =>
    `<b>${escapeHtml(r.project_name)}</b> was still running when TimeTrack last closed. ` +
    `It was stopped at ${fmtTime(r.stopped_at)}, the last time the app was open (${fmtHM(r.seconds)} saved).`);
  showNotice(lines.join('<br>'));
}

// ---------------------------------------------------------------- live updates

onDataChanged((reason) => {
  if (reason === 'paused_for_sleep') showNotice('Timer paused: the computer was asleep.', 8000);
  if (reason === 'synced') refreshCloud();
  refresh().catch((err) => console.error('refresh failed', err));
});

let lastTick = Date.now();
function tick() {
  const now = Date.now();
  if (now - lastTick > WAKE_GAP_MS) {
    // Just woke up: let the backend check for sleep now instead of on its next tick.
    api.sync().finally(() => refresh());
  }
  lastTick = now;
  // An organization's "working now" moves with others' timers too.
  if (currentView === 'stats' && Math.floor(now / 1000) % 30 === 0) renderOrgStats();
  if (!state.projects.some((p) => p.is_running)) return;
  renderProjects();
  renderToday();
  // Stats are heavier and have hover state: refresh every 5 s, never under the pointer.
  if (currentView === 'stats' && !chartHover && Math.floor(now / 1000) % 5 === 0) renderStats();
}

// ---------------------------------------------------------------- boot

setupTitlebar($('titlebar'));
useSharedTheme();
initSettings();
initCloud();
initUpdates();
const SPLASH_MIN_MS = 700; // long enough to read, not so long it slows a warm start
const bootStarted = Date.now();
/** Fades out the splash once the first data has drawn (or failed: the app still opens). */
function hideSplash() {
  const splash = $('splash');
  setTimeout(() => {
    splash.classList.add('done');
    setTimeout(() => splash.remove(), 300);
  }, Math.max(0, SPLASH_MIN_MS - (Date.now() - bootStarted)));
}
refresh()
  .then(showRecoveredRuns)
  .catch((err) => console.error('boot failed', err))
  .finally(hideSplash);
setInterval(tick, TICK_MS);
