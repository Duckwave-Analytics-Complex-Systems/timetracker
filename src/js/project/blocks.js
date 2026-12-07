// HTML building blocks shared by the Overview tab and the report, so both
// always show the same numbers the same way. They return markup strings and
// are styled by css/project.css (app, dark) and report-style.js (report, light).
import { escapeHtml, fmtDate, fmtDay, fmtHM, fmtHours, fmtTime, pct } from '../core/format.js';
import { moneyOf } from '../core/money.js';
import { bill, billedPeople } from '../core/model.js';
import { HEALTH, isMilestone } from './metrics.js';
import { L, healthText, noteText, statusText } from './text.js';

export const pill = (tone, text) => `<span class="pill tone-${tone}">${escapeHtml(text)}</span>`;

export function healthPill(m) {
  const h = HEALTH[m.health];
  return pill(h.tone, healthText(m.health));
}

export function notesHtml(notes) {
  if (!notes.length) return '';
  return `<ul class="notes">${notes.map((n) => `<li class="tone-${n.tone}">${escapeHtml(noteText(n))}</li>`).join('')}</ul>`;
}

function dueText(m) {
  if (m.daysLeft == null) return L('pdf.noDueDate', 'no due date');
  if (m.daysLeft === 0) return L('pdf.dueToday', 'due today');
  return m.daysLeft > 0
    ? L('pdf.inDays', { one: 'in {count} day', other: 'in {count} days' }, { count: m.daysLeft })
    : L('pdf.daysOverdue', { one: '{count} day overdue', other: '{count} days overdue' }, { count: -m.daysLeft });
}

function tile(label, value, sub, tone = '') {
  return `<div class="kpi${tone ? ` tone-${tone}` : ''}"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${sub}</div></div>`;
}

/**
 * A total-cost budget, shown in money: only when the rate is shown too (a
 * report without billing gets the project with no rate, and keeps to hours).
 */
const costShown = (m, project) => (m.budgetCost && project?.hourly_rate > 0 ? m.budgetCost : null);

/** Headline numbers. */
export function kpiTilesHtml(m, project, totalSeconds) {
  const cost = costShown(m, project);
  const budgetSource = cost ? L('pdf.fromTotalCost', 'total cost, {hours}', { hours: fmtHours(m.budgetH) })
    : m.budgetSource === 'hours' || m.budgetSource === 'cost' ? L('pdf.projectBudget', 'project budget')
    : m.budgetH ? L('pdf.sumOfEstimates', 'sum of phase estimates') : L('pdf.notSet', 'not set');
  const over = m.remainingH != null && m.remainingH < 0;
  const tiles = [
    tile(L('pdf.hoursSpent', 'Hours spent'), fmtHours(m.spentH), m.weeklyPace > 0
      ? L('pdf.perWeekRecently', '{pace}/week recently', { pace: fmtHours(m.weeklyPace) }) : L('pdf.noRecentActivity', 'no recent activity')),
    tile(L('pdf.budget', 'Budget'), cost ? moneyOf(project, cost.budget) : fmtHours(m.budgetH), budgetSource),
    tile(over ? L('pdf.overBudgetBy', 'Over budget by') : L('pdf.hoursRemaining', 'Hours remaining'), m.remainingH == null ? '—' : fmtHours(Math.abs(m.remainingH)),
      m.budgetUsed == null ? L('pdf.setBudgetToTrack', 'set a budget to track') : L('pdf.budgetUsedPct', '{pct} of budget used', { pct: pct(m.budgetUsed) }), over ? 'bad' : ''),
    tile(L('pdf.dueDate', 'Due date'), m.due ? fmtDate(m.due, { month: 'short', day: 'numeric', year: 'numeric' }) : '—', dueText(m),
      m.daysLeft != null && m.daysLeft < 0 && m.health !== 'done' ? 'bad' : ''),
    tile(L('pdf.forecastFinish', 'Forecast finish'), m.forecastFinish ? fmtDate(m.forecastFinish, { month: 'short', day: 'numeric', year: 'numeric' }) : '—',
      m.forecastFinish ? L('pdf.atRecentPace', 'at the recent pace')
        : m.health === 'done' ? L('pdf.completed', 'completed') : L('pdf.needsRecentActivity', 'needs recent activity'),
      m.forecastFinish && m.due && m.forecastFinish > m.due ? 'warn' : ''),
  ];
  if (project.hourly_rate > 0) {
    const people = billedPeople(project) > 1 ? ` × ${L('pdf.people', { one: '{count} person', other: '{count} people' }, { count: billedPeople(project) })}` : '';
    tiles.push(tile(L('pdf.billedToDate', 'Billed to date'), moneyOf(project, bill(project, totalSeconds)), `${moneyOf(project, project.hourly_rate)}/h${people}`, 'money'));
  }
  return `<div class="kpis">${tiles.join('')}</div>`;
}

function bar(label, fraction, { tone = 'accent', marker = null, markerLabel = '', detail = '' } = {}) {
  const w = fraction == null ? 0 : Math.min(100, Math.max(0, fraction * 100));
  const mk = marker == null ? '' : `<span class="pbar-marker" style="left:${Math.min(100, marker * 100).toFixed(1)}%" title="${escapeHtml(markerLabel)}"></span>`;
  return `
    <div class="pbar">
      <div class="pbar-top"><span>${label}</span><b>${pct(fraction)}</b></div>
      <div class="pbar-track"><div class="pbar-fill tone-${tone}" style="width:${w.toFixed(1)}%"></div>${mk}</div>
      ${detail ? `<div class="pbar-detail">${detail}</div>` : ''}
    </div>`;
}

/**
 * Work done vs time elapsed vs budget spent: the three numbers that tell the
 * story. `project`: to show a total-cost budget in money (see costShown).
 */
export function progressBarsHtml(m, project = null) {
  const cost = costShown(m, project);
  const workDetail = m.completion == null
    ? L('pdf.addPhases', 'Add phases with a progress % in the Schedule tab.')
    : `${L('pdf.planForToday', 'Plan for today: {pct}', { pct: pct(m.planned) })} <span class="pbar-key"></span>`;
  const timeDetail = m.timelineElapsed == null
    ? L('pdf.setDates', 'Set start and due dates.')
    : `${fmtDate(m.start, { month: 'short', day: 'numeric' })} → ${fmtDate(m.due)}`;
  const budgetDetail = m.budgetH == null ? L('pdf.setBudget', 'Set a budget or phase estimates.')
    : cost ? L('pdf.spentOfBudget', '{spent} of {budget}', { spent: moneyOf(project, cost.spent), budget: moneyOf(project, cost.budget) })
    : L('pdf.spentOfBudget', '{spent} of {budget}', { spent: fmtHours(m.spentH), budget: fmtHours(m.budgetH) });
  return `
    <div class="pbars">
      ${bar(L('pdf.workCompleted', 'Work completed'), m.completion, { tone: 'accent', marker: m.completion == null ? null : m.planned, markerLabel: L('pdf.plannedByToday', 'Planned by today'), detail: workDetail })}
      ${bar(L('pdf.timelineElapsed', 'Timeline elapsed'), m.timelineElapsed, { tone: 'info', detail: timeDetail })}
      ${bar(L('pdf.budgetUsed', 'Budget used'), m.budgetUsed, { tone: m.budgetUsed > 1 ? 'bad' : m.budgetUsed > (m.completion ?? 1) + 0.1 ? 'warn' : 'money', detail: budgetDetail })}
    </div>`;
}

/** Per-phase hours: tracked vs estimate, progress and status. */
export function phaseTableHtml(m) {
  if (!m.phaseRows.length && m.unassignedH < 0.01) {
    return `<div class="empty-note">${L('pdf.noPhases', 'No phases yet. Build the schedule in the Schedule tab to split hours by phase.')}</div>`;
  }
  const rows = m.phaseRows.map((r) => {
    const st = statusText(r);
    const ms = isMilestone(r);
    const dates = ms ? fmtDay(r.start_day, true) : `${fmtDay(r.start_day)} → ${fmtDay(r.end_day, true)}`;
    return `
      <tr>
        <td><span class="dot${ms ? ' ms' : ''}" style="background:var(--cat-${r.color + 1})"></span>${escapeHtml(r.name)}${r.description ? `<div class="phase-desc">${escapeHtml(r.description)}</div>` : ''}</td>
        <td class="nowrap">${dates}</td>
        <td>${pill(st.tone, st.text)}</td>
        <td class="num"><span class="mini"><span style="width:${r.progress}%;background:var(--cat-${r.color + 1})"></span></span>${r.progress}%</td>
        <td class="num">${ms ? '—' : fmtHours(r.spentH)}</td>
        <td class="num">${ms || !r.estimated_hours ? '—' : fmtHours(r.estimated_hours)}</td>
        <td class="num${r.overBudget ? ' over' : ''}">${r.remainingH == null ? '—' : fmtHours(r.remainingH)}</td>
      </tr>`;
  });
  if (m.unassignedH >= 0.01) {
    rows.push(`
      <tr class="muted-row">
        <td><span class="dot" style="background:var(--cat-other)"></span>${L('pdf.unassigned', 'Unassigned')}</td>
        <td></td><td></td><td></td>
        <td class="num">${fmtHours(m.unassignedH)}</td><td class="num">—</td><td class="num">—</td>
      </tr>`);
  }
  const totalRemaining = m.estimatedH > 0 ? m.estimatedH - m.spentH : null;
  return `
    <div class="table-wrap">
      <table class="ptable">
        <thead><tr><th>${L('pdf.phase', 'Phase')}</th><th>${L('pdf.dates', 'Dates')}</th><th>${L('pdf.status', 'Status')}</th><th class="num">${L('pdf.progress', 'Progress')}</th><th class="num">${L('pdf.tracked', 'Tracked')}</th><th class="num">${L('pdf.estimate', 'Estimate')}</th><th class="num">${L('pdf.remaining', 'Remaining')}</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
        <tfoot><tr>
          <td>${L('pdf.total', 'Total')}</td><td></td><td></td>
          <td class="num">${pct(m.completion)}</td>
          <td class="num">${fmtHours(m.spentH)}</td>
          <td class="num">${m.estimatedH > 0 ? fmtHours(m.estimatedH) : '—'}</td>
          <td class="num${totalRemaining < 0 ? ' over' : ''}">${totalRemaining == null ? '—' : fmtHours(totalRemaining)}</td>
        </tr></tfoot>
      </table>
    </div>`;
}

/**
 * Closed sessions (`sessionRows`). With `editable`, your rows carry the id the
 * History tab clicks on. A project with several people gets a Person column.
 */
export function sessionTableHtml(rows, { editable = false } = {}) {
  const showPerson = rows.some((s) => s.user_name);
  const body = rows.map((s) => `
    <tr${editable && s.mine ? ` class="row-link" data-session="${escapeHtml(s.id)}" title="Edit note or delete"` : ''}>
      <td class="nowrap">${fmtDate(new Date(s.start_ts))}</td>
      <td class="nowrap">${fmtTime(s.start_ts)} – ${fmtTime(s.end_ts)}</td>
      ${showPerson ? `<td>${escapeHtml(s.user_name ?? '')}</td>` : ''}
      <td class="num">${fmtHM(s.seconds)}</td>
      <td>${escapeHtml(s.phaseName)}</td>
      <td>${escapeHtml(s.featureName)}</td>
      <td class="session-note">${escapeHtml(s.note ?? '')}</td>
    </tr>`);
  return `
    <div class="table-wrap">
      <table class="ptable">
        <thead><tr><th>${L('pdf.date', 'Date')}</th><th>${L('pdf.time', 'Time')}</th>${showPerson ? `<th>${L('pdf.person', 'Person')}</th>` : ''}<th class="num">${L('pdf.tracked', 'Tracked')}</th><th>${L('pdf.phase', 'Phase')}</th><th>${L('pdf.feature', 'Feature')}</th><th>${L('pdf.note', 'Note')}</th></tr></thead>
        <tbody>${body.join('')}</tbody>
      </table>
    </div>`;
}

/** Per-feature hours. With `editable`, rows carry the id the Features tab clicks on. */
export function featureTableHtml(m, { editable = false } = {}) {
  const rows = m.featureRows.map((r) => `
    <tr${editable ? ` class="row-link" data-feature="${escapeHtml(r.id)}" title="Edit"` : ''}>
      <td><span class="dot" style="background:var(--cat-${r.color + 1})"></span>${escapeHtml(r.name)}</td>
      <td class="num">${fmtHours(r.spentH)}</td>
      <td class="num">${pct(r.share)}</td>
    </tr>`);
  if (m.featureUnassignedH >= 0.01) {
    rows.push(`
      <tr class="muted-row">
        <td><span class="dot" style="background:var(--cat-other)"></span>${L('pdf.unassigned', 'Unassigned')}</td>
        <td class="num">${fmtHours(m.featureUnassignedH)}</td>
        <td class="num">${pct(m.spentH > 0 ? m.featureUnassignedH / m.spentH : 0)}</td>
      </tr>`);
  }
  return `
    <div class="table-wrap">
      <table class="ptable">
        <thead><tr><th>${L('pdf.feature', 'Feature')}</th><th class="num">${L('pdf.tracked', 'Tracked')}</th><th class="num">${L('pdf.share', 'Share')}</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
        <tfoot><tr><td>${L('pdf.total', 'Total')}</td><td class="num">${fmtHours(m.spentH)}</td><td></td></tr></tfoot>
      </table>
    </div>`;
}

/** Hours per person. With `removable`, rows have the Team tab's Remove button. */
/**
 * Hours by person. With `project` and its hourly rate, also what each
 * person's hours cost (in the project's one currency).
 */
export function memberTableHtml(members, totalSeconds, { removable = false, project = null } = {}) {
  const priced = project?.hourly_rate > 0;
  const roles = { owner: L('pdf.owner', 'Owner'), member: L('pdf.member', 'Member'), former: '' };
  const rows = members.map((m) => `
    <tr>
      <td>${escapeHtml(m.display_name)}${m.is_me ? ` <span class="muted">${L('pdf.you', '(you)')}</span>` : ''}</td>
      <td>${roles[m.role] ?? ''}</td>
      <td class="num">${fmtHours(m.seconds / 3600)}</td>
      <td class="num">${pct(totalSeconds > 0 ? m.seconds / totalSeconds : 0)}</td>
      ${priced ? `<td class="num">${moneyOf(project, bill(project, m.seconds))}</td>` : ''}
      ${removable ? `<td class="num">${m.role === 'member' && !m.is_me ? `<button type="button" class="btn-secondary" data-remove="${escapeHtml(m.user_id)}">${L('pdf.remove', 'Remove')}</button>` : ''}</td>` : ''}
    </tr>`);
  return `
    <div class="table-wrap">
      <table class="ptable">
        <thead><tr><th>${L('pdf.person', 'Person')}</th><th>${L('pdf.role', 'Role')}</th><th class="num">${L('pdf.tracked', 'Tracked')}</th><th class="num">${L('pdf.share', 'Share')}</th>${priced ? `<th class="num">${L('pdf.cost', 'Cost')}</th>` : ''}${removable ? '<th></th>' : ''}</tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
    </div>`;
}

/** Legend for the cumulative-hours chart. */
export const burnupLegendHtml = () => `
  <div class="ch-legend">
    <span><i class="lg-actual"></i>${L('pdf.tracked', 'Tracked')}</span>
    <span><i class="lg-plan"></i>${L('pdf.plan', 'Plan')}</span>
    <span><i class="lg-budget"></i>${L('pdf.budget', 'Budget')}</span>
    <span><i class="lg-today"></i>${L('pdf.today', 'Today')}</span>
  </div>`;
