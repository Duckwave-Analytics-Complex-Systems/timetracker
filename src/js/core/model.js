// Live time and billing, computed from what the backend returns.
//
// The backend owns the truth: a running project has `run_started_at`, and
// the open session is only written to the DB when it closes. Everything
// "live" on screen is derived here from that one timestamp.
import { dayKey, parseDay } from './format.js';

/** Seconds of the open session (0 if not running). */
export function openSessionSeconds(p, now = Date.now()) {
  if (!p.is_running || !p.run_started_at) return 0;
  return Math.max(0, Math.floor((now - p.run_started_at) / 1000));
}

/** Total tracked seconds including the open session. */
export function liveSeconds(p, now = Date.now()) {
  return p.total_seconds + openSessionSeconds(p, now);
}

/** The multiplier on a bill. A shared project's hours already come from each person. */
export function billedPeople(p) {
  return p.shared ? 1 : Math.max(1, p.people_count || 1);
}

/** Bill = hours x hourly_rate x people_count. Mirrors `Project::bill` in db/projects.rs. */
export function bill(p, seconds) {
  return (seconds / 3600) * (p.hourly_rate || 0) * billedPeople(p);
}

/**
 * The project's budget in hours: budget_hours, else its total cost
 * (budget_amount) turned into hours at what an hour bills (rate x people).
 * Null when it has neither, or a cost but no rate. The sum of phase estimates,
 * the last fallback, is metrics.js's.
 */
export function budgetHours(p) {
  if (p.budget_hours > 0) return p.budget_hours;
  const perHour = (p.hourly_rate || 0) * billedPeople(p);
  return p.budget_amount > 0 && perHour > 0 ? p.budget_amount / perHour : null;
}

/**
 * The date to count down to ("YYYY-MM-DD") or null: the project's own due
 * date, else its last phase's end while that's still ahead. Phase dates are
 * filled in for you, so once they pass they're no reason to be late; only a
 * due date you set is (metrics.js does the same for health).
 */
export function countdownDay(dueDay, lastPhaseEnd, today = new Date()) {
  if (parseDay(dueDay)) return dueDay;
  const end = parseDay(lastPhaseEnd);
  return end && end >= new Date(today.getFullYear(), today.getMonth(), today.getDate()) ? lastPhaseEnd : null;
}

/**
 * What a project earned: the final payment entered when it was ended, else
 * its hourly bill, else (an ended project without a rate) its total-cost
 * budget, the agreed price. Null when none is known.
 */
export function earned(p, seconds) {
  if (p.final_payment > 0) return p.final_payment;
  if (p.hourly_rate > 0) return bill(p, seconds);
  return p.archived && p.budget_amount > 0 ? p.budget_amount : null;
}

/**
 * A price agreed for the whole project (a total-cost budget without an
 * hourly rate) per hour tracked so far: what an hour of it is really worth.
 * Null when there's no such price or no time.
 */
export function pricePerHour(p, seconds) {
  if (p.hourly_rate > 0 || !(p.budget_amount > 0) || !(seconds > 0)) return null;
  return p.budget_amount / (seconds / 3600);
}

/** Earned per tracked hour, or null without earnings or time. */
export function effectiveRate(p, seconds) {
  const amount = earned(p, seconds);
  return amount != null && seconds > 0 ? amount / (seconds / 3600) : null;
}

/**
 * The open session split at local midnight, as [day, projectId, seconds]
 * tuples, to add on top of the per-day rows from the DB. Must bucket days
 * exactly like `split_by_local_day` in db/days.rs.
 */
export function liveAdditions(projects, now = Date.now()) {
  const p = projects.find((x) => x.is_running && x.run_started_at);
  if (!p) return [];
  const out = [];
  let cur = Math.floor(p.run_started_at / 1000);
  const end = cur + openSessionSeconds(p, now);
  while (cur < end) {
    const d = new Date(cur * 1000);
    const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() / 1000;
    const chunkEnd = Math.min(end, nextMidnight);
    out.push([dayKey(d), p.id, chunkEnd - cur]);
    cur = chunkEnd;
  }
  return out;
}
