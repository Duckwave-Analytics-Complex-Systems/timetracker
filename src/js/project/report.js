// The progress report: a self-contained, light, printable HTML document.
//
// `reportHtml` builds the <article class="rpt"> used both for the preview in
// the Report tab and inside the exported file (`reportDocument`). All styles
// are in report-style.js and scoped under .rpt, so the exported file needs
// nothing else (no fonts, scripts or network).
import { burnupSvg, donutSvg, ganttSvg, weeklyBarsSvg } from '../core/charts.js';
import { addDays, dayKey, daysBetween, escapeHtml, fmtDate, fmtHours, fmtTime, pct } from '../core/format.js';
import { moneyOf } from '../core/money.js';
import { bill, billedPeople } from '../core/model.js';
import { burnupLegendHtml, featureTableHtml, healthPill, kpiTilesHtml, notesHtml, phaseTableHtml, progressBarsHtml, sessionTableHtml, memberTableHtml } from './blocks.js';
import { burnupSeries, isMilestone, sessionRows, summarySentence, weeklySeries } from './metrics.js';
import { REPORT_CSS } from './report-style.js';
import { L, reportLang, statusText, summaryText } from './text.js';

const UPCOMING_DAYS = 30;

function section(title, body, cls = '') {
  return `<section class="rpt-section ${cls}"><h2>${title}</h2>${body}</section>`;
}

function stat(label, value, sub = '') {
  return `<div class="rpt-stat"><div class="rpt-stat-label">${label}</div><div class="rpt-stat-value">${value}</div>${sub ? `<div class="rpt-stat-sub">${sub}</div>` : ''}</div>`;
}

function scheduleRange(m) {
  const dates = [m.start, m.due, m.today, ...m.phaseRows.flatMap((r) => [r.start, r.end])].filter(Boolean);
  const start = addDays(new Date(Math.min(...dates)), -2);
  const end = addDays(new Date(Math.max(...dates)), 2);
  return { start, end };
}

function forecastHtml(m) {
  const variance = m.eacH != null && m.budgetH ? m.eacH - m.budgetH : null;
  const finishVsDue = m.forecastFinish && m.due ? daysBetween(m.due, m.forecastFinish) : null;
  return `<div class="rpt-stats">
    ${stat(L('pdf.recentPace', 'Recent pace'), m.weeklyPace > 0 ? L('pdf.perWeek', '{pace}/week', { pace: fmtHours(m.weeklyPace) }) : '—', L('pdf.last4Weeks', 'average of the last 4 weeks'))}
    ${stat(L('pdf.plannedToday', 'Planned progress today'), pct(m.planned), L('pdf.linear', 'if every phase moved linearly'))}
    ${stat(L('pdf.efficiency', 'Hours efficiency'), m.efficiency != null ? `${m.efficiency.toFixed(2)}×` : '—', L('pdf.efficiencyHint', 'earned ÷ spent hours (1.00 = on budget)'))}
    ${stat(L('pdf.projectedHours', 'Projected total hours'), fmtHours(m.eacH), m.eacH != null ? L('pdf.spentOverCompletion', 'spent ÷ completion') : L('pdf.needs5', 'needs ≥ 5% progress'))}
    ${stat(L('pdf.projectedVsBudget', 'Projected vs budget'), variance == null ? '—' : fmtHours(variance, { sign: true }),
      variance == null ? '' : variance > 0 ? L('pdf.overBudget', 'over budget') : L('pdf.underBudget', 'under budget'))}
    ${stat(L('pdf.projectedFinish', 'Projected finish'), m.forecastFinish ? fmtDate(m.forecastFinish) : '—',
      finishVsDue == null ? '' : finishVsDue > 0
        ? L('pdf.daysAfterDue', { one: '{count} day after the due date', other: '{count} days after the due date' }, { count: finishVsDue })
        : L('pdf.daysBeforeDue', { one: '{count} day before the due date', other: '{count} days before the due date' }, { count: -finishVsDue }))}
  </div>`;
}

function billingHtml(project, m, totalSeconds) {
  const per = (hours) => (hours == null ? null : bill(project, hours * 3600));
  const people = billedPeople(project);
  return `<div class="rpt-stats">
    ${stat(L('pdf.rate', 'Rate'), `${moneyOf(project, project.hourly_rate)}/h`,
      `${people > 1 ? '× ' : ''}${L('pdf.people', { one: '{count} person', other: '{count} people' }, { count: people })}`)}
    ${stat(L('pdf.billedToDate', 'Billed to date'), moneyOf(project, bill(project, totalSeconds)), fmtHours(m.spentH))}
    ${stat(L('pdf.budgetValue', 'Budget value'), moneyOf(project, per(m.budgetH)), m.budgetH ? fmtHours(m.budgetH) : L('pdf.noBudget', 'no budget set'))}
    ${stat(L('pdf.remainingValue', 'Remaining budget value'), m.remainingH == null ? '—' : moneyOf(project, per(m.remainingH)), m.remainingH < 0 ? L('pdf.overBudget', 'over budget') : '')}
    ${stat(L('pdf.projectedTotal', 'Projected total'), moneyOf(project, per(m.eacH)), m.eacH != null ? L('pdf.atCurrentEfficiency', 'at current efficiency') : '')}
  </div>`;
}

function upcomingHtml(m) {
  const horizon = addDays(m.today, UPCOMING_DAYS);
  const items = m.phaseRows
    .filter((r) => r.status !== 'done')
    .map((r) => ({ r, date: isMilestone(r) || r.start <= m.today ? r.end : r.start, what: isMilestone(r) ? L('pdf.milestone', 'Milestone') : r.start <= m.today ? L('pdf.ends', 'Ends') : L('pdf.starts', 'Starts') }))
    .filter((x) => x.date <= horizon)
    .sort((a, b) => a.date - b.date)
    .slice(0, 8);
  if (!items.length) return `<p class="rpt-muted">${L('pdf.nothingScheduled', 'Nothing scheduled in the next {count} days.', { count: UPCOMING_DAYS })}</p>`;
  return `<ul class="rpt-upcoming">${items.map(({ r, date, what }) => {
    const st = statusText(r);
    const days = daysBetween(m.today, date);
    const when = days === 0 ? L('pdf.todayLower', 'today')
      : days > 0 ? L('pdf.inD', 'in {count} d', { count: days }) : L('pdf.dAgo', '{count} d ago', { count: -days });
    return `<li><span class="rpt-up-date">${fmtDate(date, { month: 'short', day: 'numeric' })}<small>${when}</small></span>
      <span class="dot${isMilestone(r) ? ' ms' : ''}" style="background:var(--cat-${r.color + 1})"></span>
      <span class="rpt-up-name">${what}: <b>${escapeHtml(r.name)}</b></span>
      <span class="pill tone-${st.tone}">${st.text}</span></li>`;
  }).join('')}</ul>`;
}

/**
 * opts: { author, notes, includeBilling, includePhases, includeFeatures, includeSessions, includeCharts, version }
 */
export function reportHtml(live, m, opts) {
  const { project } = live;
  const generated = new Date();
  const period = m.start || m.due
    ? `${m.start ? fmtDate(m.start) : '—'} → ${m.due ? fmtDate(m.due) : '—'}`
    : L('pdf.notScheduled', 'Not scheduled');
  const logo = project.logo_data ? `<img class="rpt-logo" src="${project.logo_data}" alt="">` : `<div class="rpt-logo rpt-logo-ph">${escapeHtml((project.name[0] || '?').toUpperCase())}</div>`;
  const { start, end } = scheduleRange(m);

  const parts = [];
  parts.push(`
    <header class="rpt-head">
      <div class="rpt-title">
        ${logo}
        <div>
          <div class="rpt-kicker">${L('pdf.kicker', 'Project progress report')}</div>
          <h1>${escapeHtml(project.name)}</h1>
          ${project.description ? `<p class="rpt-desc">${escapeHtml(project.description)}</p>` : ''}
        </div>
      </div>
      <dl class="rpt-meta">
        <div><dt>${L('pdf.reportDate', 'Report date')}</dt><dd>${fmtDate(generated)}</dd></div>
        ${opts.author ? `<div><dt>${L('pdf.preparedBy', 'Prepared by')}</dt><dd>${escapeHtml(opts.author)}</dd></div>` : ''}
        <div><dt>${L('pdf.schedule', 'Schedule')}</dt><dd>${period}</dd></div>
        <div><dt>${L('pdf.status', 'Status')}</dt><dd>${healthPill(m)}</dd></div>
      </dl>
    </header>`);

  parts.push(section(L('pdf.summary', 'Summary'), `
    <div class="rpt-summary">
      ${donutSvg(m.completion, L('pdf.complete', 'complete'), 116)}
      <div>
        <p class="rpt-lead">${escapeHtml(summaryText(project.name, m) ?? summarySentence(project.name, m))}</p>
        ${notesHtml(m.notes)}
      </div>
    </div>`));

  // Without billing, no money anywhere: the project goes in with no rate.
  const billed = opts.includeBilling ? project : { ...project, hourly_rate: 0 };
  parts.push(section(L('pdf.keyFigures', 'Key figures'), kpiTilesHtml(m, billed, live.totalSeconds)));
  parts.push(section(L('pdf.progress', 'Progress'), progressBarsHtml(m, billed)));

  if (m.phaseRows.length) {
    parts.push(section(L('pdf.schedule', 'Schedule'), `
      ${ganttSvg(m.phaseRows, { start, end, today: m.today, due: m.due })}
      <div class="ch-legend"><span><i class="lg-progress"></i>${L('pdf.progress', 'Progress')}</span><span><i class="lg-remaining"></i>${L('pdf.remaining', 'Remaining')}</span><span><i class="lg-today"></i>${L('pdf.today', 'Today')}</span><span><i class="lg-due"></i>${L('pdf.dueDate', 'Due date')}</span></div>`, 'rpt-wide'));
  }
  if (opts.includePhases) parts.push(section(L('pdf.hoursByPhase', 'Hours by phase'), phaseTableHtml(m)));
  if (opts.includeFeatures && m.featureRows.length) parts.push(section(L('pdf.hoursByFeature', 'Hours by feature'), featureTableHtml(m)));
  if (opts.includePeople && live.members.length > 1) parts.push(section(L('pdf.hoursByPerson', 'Hours by person'), memberTableHtml(live.members, live.totalSeconds, { project: billed })));
  const noted = opts.includeSessions ? sessionRows(live).filter((s) => s.note) : [];
  if (noted.length) parts.push(section(L('pdf.sessionNotes', 'Session notes'), sessionTableHtml(noted), 'rpt-wide'));
  if (opts.includeCharts) {
    parts.push(`<div class="rpt-two">
      ${section(L('pdf.hoursPerWeek', 'Hours per week'), weeklyBarsSvg(weeklySeries(live.daily, m), { W: 420, H: 200 }))}
      ${section(L('pdf.cumulativeHours', 'Cumulative hours'), burnupLegendHtml() + burnupSvg(burnupSeries(live.daily, m, live.phases), { W: 420, H: 200 }))}
    </div>`);
  }
  parts.push(section(L('pdf.forecast', 'Forecast'), forecastHtml(m)));
  if (opts.includeBilling && project.hourly_rate > 0) parts.push(section(L('pdf.billing', 'Billing'), billingHtml(project, m, live.totalSeconds)));
  if (m.phaseRows.length) parts.push(section(L('pdf.nextDays', 'Next {count} days', { count: UPCOMING_DAYS }), upcomingHtml(m)));
  if (opts.notes?.trim()) {
    const paragraphs = opts.notes.trim().split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
    parts.push(section(L('pdf.notes', 'Notes'), `<div class="rpt-notes">${paragraphs}</div>`));
  }

  parts.push(`<footer class="rpt-foot">
    <span>${L('pdf.generatedWith', 'Generated with TimeTrack')}${opts.version ? ` ${escapeHtml(opts.version)}` : ''} · ${fmtDate(generated)} ${fmtTime(generated.getTime())}</span>
    <span>${L('pdf.footnote', 'Hours are tracked time; progress % is reported per phase.')}</span>
  </footer>`);

  return `<article class="rpt">${parts.join('')}</article>`;
}

/** The complete standalone file. */
export function reportDocument(articleHtml, title) {
  return `<!DOCTYPE html>
<html lang="${reportLang()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${REPORT_CSS}</style>
</head>
<body class="rpt-page">
${articleHtml}
</body>
</html>
`;
}

/** "acme-redesign-progress-2026-10-12.html" */
export function reportFileName(project) {
  const slug = project.name.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 50) || 'project';
  return `${slug}-${L('pdf.fileWord', 'progress')}-${dayKey(new Date())}.html`;
}
