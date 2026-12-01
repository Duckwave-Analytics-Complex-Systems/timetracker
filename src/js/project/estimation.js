// How good your estimates are: finished (filed) projects with a budget,
// what they took / what was budgeted. Pure functions, shared with the desktop.
//
// A ratio of 1.18 means the work took 18% more than budgeted; 0.9 means 10% less.
//
// The budget is optional, and is one of (the first that applies):
//   - hours (budget_hours): compared with the hours tracked;
//   - a total cost (budget_amount, the project's currency): compared with the
//     cost of the hours tracked at its hourly rate. Without a rate there's no
//     cost to compare, so the project is left out;
//   - neither: the sum of its phases' estimates, in hours.
// The ratio has no unit, so projects in hours, in costs and in different
// currencies are compared together.
import { bill } from '../core/model.js';

export const MIN_PROJECTS = 3; // finished budgeted projects before anything is shown
export const MIN_PHASE_SAMPLES = 2; // phases with the same name before a phase line is shown
export const TREND_SIZE = 6; // the most recent projects in the trend
export const ON_TARGET = 0.05; // within ±5% reads as "on target"

export function median(xs) {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Distance from a perfect estimate; 2× over and 2× under are equally far. */
const miss = (ratio) => Math.abs(Math.log(ratio));

/** Hours estimated for each project's phases (milestones left out): project id -> hours. */
export function phaseEstimates(phases) {
  const out = new Map();
  for (const ph of phases) {
    if (ph.kind === 'milestone' || !(ph.estimated_hours > 0)) continue;
    out.set(ph.project_id, (out.get(ph.project_id) || 0) + ph.estimated_hours);
  }
  return out;
}

/**
 * What `p` was budgeted and what it took, in the same unit:
 * { unit: 'hours' | 'cost', source: 'hours' | 'cost' | 'phases', budget, actual },
 * or null when it can't be compared (no budget, or a cost without a rate).
 * `phaseHours`: the sum of its phase estimates, the budget when none is set.
 */
export function budgetOf(p, phaseHours = 0) {
  const hours = (p.total_seconds || 0) / 3600;
  if (p.budget_hours > 0) return { unit: 'hours', source: 'hours', budget: p.budget_hours, actual: hours };
  if (p.budget_amount > 0) {
    return p.hourly_rate > 0
      ? { unit: 'cost', source: 'cost', budget: p.budget_amount, actual: bill(p, p.total_seconds || 0) }
      : null;
  }
  if (phaseHours > 0) return { unit: 'hours', source: 'phases', budget: phaseHours, actual: hours };
  return null;
}

/**
 * The samples: filed projects with a budget (see budgetOf) and tracked time,
 * oldest first. Each: { id, name, unit, source, budget, actual, ratio, endedAt }.
 * `projects`: [{ id, name, archived, archived_at, budget_hours, budget_amount,
 * hourly_rate, people_count, shared, total_seconds }]; `phases` as in phaseAccuracy.
 */
export function projectSamples(projects, phases = []) {
  const estimates = phaseEstimates(phases);
  const out = [];
  for (const p of projects) {
    if (!p.archived || !(p.total_seconds > 0)) continue;
    const b = budgetOf(p, estimates.get(p.id) || 0);
    if (!b) continue;
    out.push({ id: p.id, name: p.name, ...b, ratio: b.actual / b.budget, endedAt: p.archived_at ?? 0 });
  }
  return out.sort((a, b) => a.endedAt - b.endedAt);
}

/**
 * Phases of the sample projects grouped by name (case and spaces ignored).
 * Milestones, phases without an estimate and phases no time was booked to
 * are left out. `phases`: [{ project_id, name, kind, estimated_hours, spent_seconds }].
 * Returns [{ name, ratio (median), samples }] with at least MIN_PHASE_SAMPLES,
 * the furthest from target first.
 */
export function phaseAccuracy(phases, projectIds) {
  const groups = new Map();
  for (const ph of phases) {
    if (!projectIds.has(ph.project_id) || ph.kind === 'milestone') continue;
    if (!(ph.estimated_hours > 0) || !(ph.spent_seconds > 0)) continue;
    const key = String(ph.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!key) continue;
    const g = groups.get(key) ?? { name: String(ph.name).trim(), ratios: [] };
    g.ratios.push(ph.spent_seconds / 3600 / ph.estimated_hours);
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.ratios.length >= MIN_PHASE_SAMPLES)
    .map((g) => ({ name: g.name, ratio: median(g.ratios), samples: g.ratios.length }))
    .sort((a, b) => miss(b.ratio) - miss(a.ratio));
}

/**
 * Everything the Estimates view shows. `needed` > 0 means not enough
 * finished projects yet (and the rest is empty).
 */
export function estimationSummary(projects, phases = []) {
  const samples = projectSamples(projects, phases);
  const needed = Math.max(0, MIN_PROJECTS - samples.length);
  if (needed > 0) return { count: samples.length, needed, ratio: null, trend: [], best: null, worst: null, phases: [] };
  const byMiss = [...samples].sort((a, b) => miss(a.ratio) - miss(b.ratio));
  const ratio = median(samples.map((s) => s.ratio));
  return {
    count: samples.length,
    needed: 0,
    ratio,
    onTarget: samples.filter((s) => Math.abs(s.ratio - 1) <= ON_TARGET).length,
    trend: samples.slice(-TREND_SIZE),
    best: byMiss[0],
    worst: byMiss[byMiss.length - 1],
    phases: phaseAccuracy(phases, new Set(samples.map((s) => s.id))),
  };
}

/** What a budget of `hours` (or of a cost) usually turns into, from the median ratio (null without one). */
export function likelyHours(hours, ratio) {
  if (!(hours > 0) || !(ratio > 0)) return null;
  return hours * ratio;
}

/** 'over' | 'under' | 'onTarget' for a ratio. */
export function direction(ratio) {
  if (Math.abs(ratio - 1) <= ON_TARGET) return 'onTarget';
  return ratio > 1 ? 'over' : 'under';
}
