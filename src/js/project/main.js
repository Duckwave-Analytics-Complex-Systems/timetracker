// Entry point of a project window (project.html).
//
// Loads one project's detail (project + phases + features + sessions + per-day hours + members) from the
// backend, folds in the running timer, computes metrics once, and hands them
// to whichever tab is visible. Reloads on every `data-changed` event, so
// edits made here, in the widget, or in another window all show up.
import { api, onDataChanged } from '../core/api.js';
import { escapeHtml, fmtDate, fmtHMS, fmtTime, formatCurrency } from '../core/format.js';
import { applyMoneyProfile, currencyOf, moneyOf, setOrgCurrencies } from '../core/money.js';
import { bill, billedPeople, effectiveRate, liveSeconds, pricePerHour } from '../core/model.js';
import { appWindow, getAppVersion, saveDialog, writeTextFile } from '../core/tauri.js';
import { setupTitlebar } from '../core/titlebar.js';
import { editNote, toggleTimer } from '../core/session-notes.js';
import { useSharedTheme } from '../core/theme.js';
import { featureTableHtml, memberTableHtml, pill, sessionTableHtml } from './blocks.js';
import { openFeatureDialog } from './feature-dialog.js';
import { isDragging, renderGantt, scrollToToday, ZOOMS } from './gantt.js';
import { computeMetrics, HEALTH, isMilestone, sessionRows, withLiveTime } from './metrics.js';
import { addableMembers, canManageMembers } from '../core/orgs.js';
import { can, canAddProject, isPaused, loadPlan } from '../core/plan.js';
import { explainPaused, lockedHtml, onLockClick, openPremium, proBadge } from '../core/premium-ui.js';
import { renderOverview } from './overview.js';
import { openPhaseDialog } from './phase-dialog.js';
import { reportDocument, reportFileName, reportHtml } from './report.js';
import { REPORT_CSS } from './report-style.js';

const PROJECT_ID = appWindow.label.replace(/^project-/, '');
const ZOOM_KEY = 'timetrack:gantt-zoom';
const AUTHOR_KEY = 'timetrack:report-author';
const LIVE_REDRAW_MS = 30_000; // while running, refresh the heavier tabs this often
const WAKE_GAP_MS = 5000;

const $ = (id) => document.getElementById(id);

let detail = null; // { project, phases, features, sessions, daily, members } from the backend
let cloud = null; // cloud sync status, for the Team tab
let orgs = []; // your organizations, for the project's (header, Team tab)
let orgPeople = []; // the people of the project's organization, to add from
let projects = []; // your active projects, for the plan
let tier = null; // what your plan lets you do (core/plan.js)
let tab = 'overview';
let zoom = ZOOMS[localStorage.getItem(ZOOM_KEY)] ? localStorage.getItem(ZOOM_KEY) : 'week';
let appVersion = '';

// ---------------------------------------------------------------- loading

async function load() {
  try {
    [detail, cloud, orgs, projects] = await Promise.all([
      api.projectDetail(PROJECT_ID), api.cloudStatus(), api.orgs().catch(() => []), api.projects().catch(() => []),
    ]);
    tier = await loadPlan(projects);
    setOrgCurrencies(orgs); // before anything draws money
    applyMoneyProfile(cloud?.profile); // your currency and exchange rates, from the phone
    const orgId = detail.project.org_id;
    orgPeople = orgId && orgs.some((o) => o.id === orgId) ? await api.orgMembers(orgId).catch(() => []) : [];
    await loadHistory(); // a filtered History follows changes too
  } catch (err) {
    console.error(err);
    appWindow.close(); // the project was deleted
    return;
  }
  render();
}

let reloadTimer = null;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(load, 120); // several events often arrive together
}

function snapshot() {
  const live = withLiveTime(detail);
  return { live, m: computeMetrics(live) };
}

function render() {
  if (!detail) return;
  const { live, m } = snapshot();
  renderHeader(live, m);
  if (tab === 'overview') renderOverview($('tabOverview'), { live, m });
  if (tab === 'schedule') renderSchedule(live, m);
  if (tab === 'features') renderFeatures(live, m);
  if (tab === 'history') renderHistory(live);
  if (tab === 'team') renderTeam(live);
  if (tab === 'report') renderReportPreview(live, m);
  const reportTab = document.querySelector('.tab[data-tab="report"]');
  reportTab.innerHTML = `Report${can(tier, 'report') ? '' : proBadge()}`;
}

/** The free plan keeps the timer off this project (a running one can still stop). */
const lockedOut = () => !detail.project.is_running && isPaused(tier, detail.project);

// ---------------------------------------------------------------- header + timer

function renderHeader(live, m) {
  const p = live.project;
  document.title = `${p.name} · TimeTrack`;
  $('windowTitle').textContent = p.name;
  $('projName').textContent = p.name;
  $('projLogo').innerHTML = p.logo_data
    ? `<img class="proj-logo" src="${p.logo_data}" alt="" />`
    : `<div class="proj-logo logo-placeholder">${escapeHtml((p.name[0] || '?').toUpperCase())}</div>`;

  const meta = [pill(HEALTH[m.health].tone, HEALTH[m.health].label)];
  if (p.hourly_rate > 0) meta.push(`<span class="earnings">${moneyOf(p, p.hourly_rate)}/h${billedPeople(p) > 1 ? ` × ${billedPeople(p)}` : ''}</span>`);
  const org = orgs.find((o) => o.id === p.org_id);
  if (org) meta.push(`<span>In ${escapeHtml(org.name)}${p.managed_only ? ' (as admin)' : ''}</span>`);
  if (p.shared) meta.push(`<span>${p.is_owner && !p.managed_only ? 'Shared by you' : 'Shared with you'}</span>`);
  meta.push(`<span>Created ${fmtDate(new Date(p.created_at))}</span>`);
  if (p.archived && p.archived_at) meta.push(`<span>Ended ${fmtDate(new Date(p.archived_at))}</span>`);
  if (p.final_payment > 0) {
    const rate = effectiveRate(p, p.total_seconds);
    meta.push(`<span class="earnings">Paid ${moneyOf(p, p.final_payment)}${rate != null ? ` · ${moneyOf(p, rate)}/h` : ''}</span>`);
  } else if (p.budget_amount > 0 && !(p.hourly_rate > 0)) {
    // A price for the whole project: what an hour of it is worth so far.
    const rate = pricePerHour(p, live.totalSeconds);
    meta.push(`<span class="earnings" title="The total cost divided by the hours tracked">Price ${moneyOf(p, p.budget_amount)}${rate != null ? ` · ${moneyOf(p, rate)}/h so far` : ''}</span>`);
  }
  $('projMeta').innerHTML = meta.join('<span class="sep">·</span>');

  fillBookingSelect($('phaseSelect'), [{ id: '', name: 'No phase (unassigned)' }, ...live.phases.filter((ph) => !isMilestone(ph))], p.active_phase_id, p.archived);
  fillBookingSelect($('featureSelect'), [{ id: '', name: 'No feature (unassigned)' }, ...live.features], p.active_feature_id, p.archived);
  $('timerBtn').disabled = p.archived;
  $('archivedBanner').classList.toggle('hidden', !p.archived);
  $('restoreBtn').classList.toggle('hidden', !p.is_owner);
  renderTimer();
}

function fillBookingSelect(select, options, value, disabled) {
  if (document.activeElement !== select) {
    select.innerHTML = options.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('');
    select.value = value || '';
  }
  select.disabled = disabled;
}

function renderTimer() {
  const p = detail.project;
  const secs = liveSeconds(p);
  $('timerTime').textContent = fmtHMS(secs);
  $('projTimer').classList.toggle('running', p.is_running);
  $('timerBtn').textContent = p.is_running ? 'Pause' : lockedOut() ? '🔒 Start' : 'Start';
  const parts = [p.is_running ? `Running since ${fmtTime(p.run_started_at)}` : lockedOut() ? 'Locked on the free plan' : 'Paused'];
  if (p.hourly_rate > 0) parts.push(moneyOf(p, bill(p, secs)));
  $('timerSub').textContent = parts.join(' · ');
}

$('timerBtn').addEventListener('click', () => {
  if (lockedOut()) return explainPaused(tier, detail.project, load);
  toggleTimer(detail.project, (action) => action().catch((err) => alert(String(err))));
});
$('phaseSelect').addEventListener('change', (e) => {
  api.setActivePhase(PROJECT_ID, e.target.value || null).catch((err) => alert(String(err)));
});
$('featureSelect').addEventListener('change', (e) => {
  api.setActiveFeature(PROJECT_ID, e.target.value || null).catch((err) => alert(String(err)));
});
$('restoreBtn').addEventListener('click', () => {
  // Back in the list it takes a slot again.
  const p = detail.project;
  if (p.is_owner && !p.managed_only && !canAddProject(tier, projects)) return openPremium(tier, 'projects');
  api.restoreProject(PROJECT_ID);
});

// ---------------------------------------------------------------- tabs

onLockClick($('reportLocked'), () => tier);

function setTab(name) {
  tab = name;
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  for (const t of ['overview', 'schedule', 'features', 'history', 'team', 'report']) {
    $(`tab${t[0].toUpperCase()}${t.slice(1)}`).classList.toggle('hidden', t !== name);
  }
  render();
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));

// ---------------------------------------------------------------- schedule tab

const plan = { start: $('planStart'), due: $('planDue'), budget: $('planBudget'), desc: $('planDesc') };
// The budget is optional, in hours or as the project's total cost (never both).
// `budgetUnit` is the unit picked here and not saved yet; null = the saved one.
let budgetUnit = null;
const savedUnit = (p) => (p.budget_amount > 0 ? 'cost' : 'hours');

function renderSchedule(live, m) {
  const p = live.project;
  // Don't overwrite a field the user is typing in.
  if (!$('planForm').contains(document.activeElement)) {
    plan.start.value = p.start_day || '';
    plan.due.value = p.due_day || '';
    plan.desc.value = p.description || '';
  }
  for (const field of Object.values(plan)) field.disabled = !p.is_owner;
  const unit = budgetUnit ?? savedUnit(p);
  if (document.activeElement !== plan.budget) {
    const saved = unit === 'cost' ? p.budget_amount : unit === savedUnit(p) ? p.budget_hours : null;
    plan.budget.value = saved > 0 ? saved : '';
  }
  $('budgetUnit').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.unit === unit));
    b.disabled = !p.is_owner;
  });
  const currency = currencyOf(p) || formatCurrency();
  $('planBudgetLabel').textContent = unit === 'cost' ? `Budget (${currency})` : 'Budget (hours)';
  plan.budget.placeholder = unit === 'cost' ? 'Optional'
    : m.estimatedH > 0 ? `Sum of phases: ${Math.round(m.estimatedH)}` : 'Sum of phases';
  plan.budget.title = unit === 'cost' && !(p.hourly_rate > 0)
    ? 'Without an hourly rate, a cost budget is not counted in estimation accuracy.' : '';
  $('zoomSeg').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.zoom === zoom)));
  const readOnly = p.archived;
  $('addPhaseBtn').disabled = readOnly;
  $('addMilestoneBtn').disabled = readOnly;

  if (isDragging()) return; // never redraw under the user's pointer
  renderGantt($('ganttHost'), {
    project: p,
    metrics: m,
    zoom,
    onEdit: (row) => !readOnly && openPhaseDialog({ project: p, phases: live.phases, phase: row }),
    onMove: (row, startDay, endDay) => {
      if (readOnly) return render();
      api.savePhase({ ...phaseInput(row), start_day: startDay, end_day: endDay }).catch((err) => {
        alert(String(err));
        render();
      });
    },
  });
}

function phaseInput(row) {
  const { id, project_id, name, kind, color, start_day, end_day, estimated_hours, progress } = row;
  return { id, project_id, name, kind, color, start_day, end_day, estimated_hours, progress };
}

/** The budget field as { budget_hours, budget_amount }: one of them, or neither. */
function budgetFields() {
  const value = parseFloat(plan.budget.value) > 0 ? parseFloat(plan.budget.value) : null;
  const unit = budgetUnit ?? savedUnit(detail?.project ?? {});
  return unit === 'cost' ? { budget_hours: null, budget_amount: value } : { budget_hours: value, budget_amount: null };
}

$('budgetUnit').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-unit]');
  if (!b || b.disabled) return;
  budgetUnit = b.dataset.unit;
  plan.budget.value = ''; // a number in the other unit means nothing here
  render();
  plan.budget.focus();
});

async function savePlan() {
  const status = $('planStatus');
  if (plan.start.value && plan.due.value && plan.due.value < plan.start.value) {
    status.textContent = 'The due date is before the start date.';
    status.className = 'panel-hint error';
    return;
  }
  try {
    await api.updatePlan(PROJECT_ID, {
      description: plan.desc.value,
      start_day: plan.start.value || null,
      due_day: plan.due.value || null,
      ...budgetFields(),
    });
    budgetUnit = null;
    status.textContent = 'Saved ✓';
    status.className = 'panel-hint ok';
    setTimeout(() => { status.textContent = ''; }, 2000);
  } catch (err) {
    status.textContent = String(err);
    status.className = 'panel-hint error';
  }
}
$('planForm').addEventListener('change', savePlan);
$('planForm').addEventListener('submit', (e) => e.preventDefault());

$('zoomSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-zoom]');
  if (!b) return;
  zoom = b.dataset.zoom;
  try { localStorage.setItem(ZOOM_KEY, zoom); } catch { /* ignore */ }
  render();
});
$('todayBtn').addEventListener('click', () => scrollToToday($('ganttHost')));
$('addPhaseBtn').addEventListener('click', () => openPhaseDialog({ project: detail.project, phases: detail.phases, newKind: 'phase' }));
$('addMilestoneBtn').addEventListener('click', () => openPhaseDialog({ project: detail.project, phases: detail.phases, newKind: 'milestone' }));

// ---------------------------------------------------------------- features tab

function renderFeatures(live, m) {
  $('addFeatureBtn').disabled = live.project.archived;
  $('featuresHost').innerHTML = m.featureRows.length
    ? featureTableHtml(m, { editable: !live.project.archived })
    : '<div class="empty-note">No features yet. Add one for each piece of work, then pick it next to the timer to see how much time it takes.</div>';
}

$('addFeatureBtn').addEventListener('click', () => openFeatureDialog({ project: detail.project, features: detail.features }));
$('featuresHost').addEventListener('click', (e) => {
  const id = e.target.closest('tr[data-feature]')?.dataset.feature;
  const feature = detail.features.find((f) => f.id === id);
  if (feature) openFeatureDialog({ project: detail.project, features: detail.features, feature });
});

// ---------------------------------------------------------------- history tab

// Whose sessions History shows: null (everyone), 'former' or a user id. The
// rows come filtered from the database (api.listSessions), not from `detail`.
let historyWho = null;
let historySessions = null; // the filtered rows, while historyWho is set

/** Loads the filtered rows for `historyWho` (none needed for everyone). */
async function loadHistory() {
  historySessions = historyWho ? await api.listSessions(PROJECT_ID, historyWho).catch(() => []) : null;
}

/** Everyone, each person in the project and, if they tracked time, former members. Shared projects only. */
function renderHistoryFilter(members) {
  const shared = members.length > 1;
  $('historyFilter').classList.toggle('hidden', !shared);
  if (!shared) return;
  const options = [
    { key: '', name: 'Everyone' },
    ...members.map((m) => ({
      key: m.role === 'former' ? 'former' : m.user_id,
      name: m.role === 'former' ? 'Former members' : m.is_me ? 'You' : m.display_name,
    })),
  ];
  $('historyWho').innerHTML = options.map((o) =>
    `<button type="button" data-who="${escapeHtml(o.key)}" aria-pressed="${(historyWho ?? '') === o.key}">${escapeHtml(o.name)}</button>`).join('');
}

function renderHistory(live) {
  // A person who left meanwhile: back to everyone.
  const keys = live.members.map((m) => (m.role === 'former' ? 'former' : m.user_id));
  if (historyWho && !keys.includes(historyWho)) { historyWho = null; historySessions = null; }
  renderHistoryFilter(live.members);
  const rows = sessionRows({ ...live, sessions: historySessions ?? live.sessions });
  $('historyHost').innerHTML = rows.length
    ? sessionTableHtml(rows, { editable: !live.project.archived })
    : `<div class="empty-note">${historyWho ? 'No sessions by this person.' : 'No sessions yet. Each time the timer stops, the session appears here.'}</div>`;
}

$('historyWho').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-who]');
  if (!b) return;
  historyWho = b.dataset.who || null;
  await loadHistory();
  render();
});

$('historyHost').addEventListener('click', (e) => {
  const id = e.target.closest('tr[data-session]')?.dataset.session;
  const session = detail.sessions.find((s) => s.id === id);
  if (session) editNote(session).catch((err) => alert(String(err)));
});

// ---------------------------------------------------------------- team tab

function renderTeam(live) {
  const p = live.project;
  const signedIn = !!cloud?.signed_in;
  const org = orgs.find((o) => o.id === p.org_id);
  const manage = signedIn && canManageMembers(p);
  // An organization's project takes only its people: pick them instead of typing a code.
  $('addMemberForm').classList.toggle('hidden', !(manage && !org));
  $('addOrgMemberForm').classList.toggle('hidden', !(manage && org));
  if (manage && org) fillOrgPick(org, live.members);
  $('teamLeave').classList.toggle('hidden', !(signedIn && !p.is_owner));
  $('teamHint').textContent = org
    ? (manage
      ? `Members can edit phases and features and track their own time. You, the project owner and ${org.name}'s admins change the plan, rate and members.`
      : `Only the project owner and ${org.name}'s admins change the plan, rate and members.`)
    : p.is_owner
      ? 'Members can edit phases and features and track their own time. Only you change the plan, rate and members.'
      : 'Only the owner can change the plan, rate and members.';
  if (!signedIn) {
    $('teamHost').innerHTML = '<div class="empty-note">Sign in to Cloud sync to share this project (Settings ☰ → Cloud sync).</div>';
  } else if (live.members.length) {
    $('teamHost').innerHTML = memberTableHtml(live.members, live.totalSeconds, { removable: p.is_owner, project: p });
  } else {
    $('teamHost').innerHTML = '<div class="empty-note">This project hasn\'t synced yet.</div>';
  }
}

$('addMemberForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('memberCode').value.trim();
  if (!code) return;
  $('addMemberBtn').disabled = true;
  $('teamStatus').textContent = 'Adding…';
  try {
    const name = await api.addMember(PROJECT_ID, code);
    $('memberCode').value = '';
    $('teamStatus').textContent = `Added ${name}. They'll see this project and its history the next time they sync.`;
    await load();
  } catch (err) {
    $('teamStatus').textContent = String(err);
  } finally {
    $('addMemberBtn').disabled = false;
  }
});

/** The organization's people who aren't in the project yet, in the picker. */
function fillOrgPick(org, members) {
  const select = $('orgMemberPick');
  if (document.activeElement === select) return;
  const addable = addableMembers(orgPeople, members.filter((m) => m.user_id));
  $('orgPickLabel').textContent = `Add someone from ${org.name}`;
  select.innerHTML = addable.length
    ? addable.map((m) => `<option value="${escapeHtml(m.user_id)}">${escapeHtml(m.display_name)}</option>`).join('')
    : `<option value="">Everyone in ${escapeHtml(org.name)} is already here</option>`;
  select.disabled = !addable.length;
  $('addOrgMemberBtn').disabled = !addable.length;
}

$('addOrgMemberForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const userId = $('orgMemberPick').value;
  if (!userId) return;
  $('addOrgMemberBtn').disabled = true;
  $('teamStatus').textContent = 'Adding…';
  try {
    const name = await api.addMemberById(PROJECT_ID, userId);
    $('teamStatus').textContent = `Added ${name}. They'll see this project and its history the next time they sync.`;
    await load();
  } catch (err) {
    $('teamStatus').textContent = String(err);
  } finally {
    $('addOrgMemberBtn').disabled = false;
  }
});

$('teamHost').addEventListener('click', async (e) => {
  const userId = e.target.closest('button[data-remove]')?.dataset.remove;
  const member = detail.members.find((m) => m.user_id === userId);
  if (!member || !confirm(`Remove ${member.display_name} from "${detail.project.name}"?\nThe time they tracked stays on the project.`)) return;
  try {
    await api.removeMember(PROJECT_ID, userId);
    $('teamStatus').textContent = `Removed ${member.display_name}.`;
    await load();
  } catch (err) {
    $('teamStatus').textContent = String(err);
  }
});

$('leaveBtn').addEventListener('click', async () => {
  const me = detail.members.find((m) => m.is_me);
  if (!me || !confirm(`Leave "${detail.project.name}"?\nIt's removed from your devices. The time you tracked stays with the project, and the owner can add you back.`)) return;
  try {
    await api.removeMember(PROJECT_ID, me.user_id);
  } catch (err) {
    $('teamStatus').textContent = String(err);
  }
});

// ---------------------------------------------------------------- report tab

const reportAuthor = $('reportAuthor');
try { reportAuthor.value = localStorage.getItem(AUTHOR_KEY) || ''; } catch { /* ignore */ }
let billingTouched = false;

function reportOptions() {
  return {
    author: reportAuthor.value.trim(),
    notes: $('reportNotes').value,
    includePhases: $('optPhases').checked,
    includeFeatures: $('optFeatures').checked,
    includeSessions: $('optSessions').checked,
    includePeople: $('optPeople').checked,
    includeCharts: $('optCharts').checked,
    includeBilling: $('optBilling').checked,
    version: appVersion,
  };
}

function renderReportPreview(live, m) {
  const locked = !can(tier, 'report');
  $('reportLocked').classList.toggle('hidden', !locked);
  $('reportLayout').classList.toggle('hidden', locked);
  if (locked) {
    $('reportLocked').innerHTML = lockedHtml('report');
    return;
  }
  if (!billingTouched) $('optBilling').checked = live.project.hourly_rate > 0;
  $('optBilling').disabled = !(live.project.hourly_rate > 0);
  $('optPeopleRow').classList.toggle('hidden', live.members.length < 2);
  $('reportPreview').innerHTML = `<style>${REPORT_CSS}</style>${reportHtml(live, m, reportOptions())}`;
}

let previewTimer = null;
$('tabReport').querySelector('.report-options').addEventListener('input', (e) => {
  if (e.target.id === 'optBilling') billingTouched = true;
  if (e.target === reportAuthor) {
    try { localStorage.setItem(AUTHOR_KEY, reportAuthor.value.trim()); } catch { /* ignore */ }
  }
  clearTimeout(previewTimer);
  previewTimer = setTimeout(render, 250);
});

$('exportReportBtn').addEventListener('click', async () => {
  const { live, m } = snapshot();
  const p = live.project;
  try {
    const path = await saveDialog({
      defaultPath: reportFileName(p),
      filters: [{ name: 'HTML report', extensions: ['html'] }],
    });
    if (!path) return;
    await writeTextFile(path, reportDocument(reportHtml(live, m, reportOptions()), `${p.name} · Progress report`));
    $('reportStatus').textContent = `Saved to ${path}`;
  } catch (err) {
    $('reportStatus').textContent = `Export failed: ${err}`;
  }
});
$('printReportBtn').addEventListener('click', () => {
  render(); // print the latest numbers
  window.print(); // print CSS shows only the report (css/project.css)
});

// ---------------------------------------------------------------- live updates + boot

onDataChanged(scheduleReload);

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  if (now - lastTick > WAKE_GAP_MS) api.sync().finally(load);
  lastTick = now;
  if (!detail?.project.is_running) return;
  renderTimer();
  if (now % LIVE_REDRAW_MS < 1000 && tab !== 'report') render();
}, 1000);

setupTitlebar($('titlebar'));
useSharedTheme();
getAppVersion().then((v) => { appVersion = v; });
load();
