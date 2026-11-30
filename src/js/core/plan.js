// What this person's plan lets them do on this computer: the free plan, the
// 30-day trial or Premium. The same rules as the Android app's src/lib/plan.js;
// keep the two in step.
//
// Premium is bought once, for life, in the phone app (Google Play or the App
// Store) and belongs to the account: this computer learns it from the server
// (my_plan(), see sync.rs `sync_plan`) once signed in to Cloud sync. There is
// nothing to buy here yet.
//
// The trial: TRIAL_DAYS from this computer's first launch, or from the
// account's creation once signed in, whichever ends first.
//
// The free plan never blocks sync and never hides or deletes data. It stops
// new projects past FREE_PROJECTS and locks the extras. With more projects of
// your own than that, FREE_PROJECTS of them keep the timer (the ones chosen,
// or until then the most recently used) and the rest are paused: readable,
// but the timer won't start on them. A paused one becomes active only into a
// slot freed by filing an active one. The choice belongs to the account: it
// goes to the server and every device keeps the same projects; the server
// won't start a paused project's timer either.
import { api } from './api.js';

export const TRIAL_DAYS = 30;
export const FREE_PROJECTS = 3;
const DAY_MS = 86_400_000;

/** What only Premium (and the trial) unlocks. */
export const FEATURES = {
  projects: 'Unlimited projects',
  'stats.longRanges': 'Stats over 30 days and 12 weeks',
  'stats.heatmap': 'Active hours',
  report: 'Progress reports',
  orgStats: 'Organization dashboard',
};

const KEYS = {
  trialStart: 'timetrack:trial-started',
  // 'free' | 'premium': see the plan as it would be. Set from the devtools console:
  // localStorage.setItem('timetrack:plan-override', 'free'), then reload.
  override: 'timetrack:plan-override',
};

function trialStart(now) {
  try {
    const saved = Number(localStorage.getItem(KEYS.trialStart));
    if (saved > 0) return saved;
    localStorage.setItem(KEYS.trialStart, String(now));
  } catch { /* ignore */ }
  return now;
}

/** A project that takes one of the free plan's slots: active, and yours (not just one you're in or manage). */
export const takesSlot = (p) => !p.archived && p.is_owner && !p.managed_only;

// Running first, then the last used, then the newest.
const byRecent = (a, b) => (Number(!!b.is_running) - Number(!!a.is_running))
  || ((b.last_used_at || 0) - (a.last_used_at || 0)) || ((b.created_at || 0) - (a.created_at || 0));

/**
 * Which of your active `projects` keep the timer: { active, paused } (ids),
 * `freeSlots` (paused ones can move into these) and `needsChoice` (more than
 * fit, and none chosen yet). `chosen`: the ids chosen, or null.
 */
export function slotsOf(projects, unlocked, chosen) {
  const owned = projects.filter(takesSlot);
  if (unlocked || owned.length <= FREE_PROJECTS) {
    return { active: owned.map((p) => p.id), paused: [], freeSlots: Math.max(0, FREE_PROJECTS - owned.length), needsChoice: false };
  }
  const kept = (chosen ? owned.filter((p) => chosen.includes(p.id)) : [...owned]).sort(byRecent).slice(0, FREE_PROJECTS);
  const active = kept.map((p) => p.id);
  return {
    active,
    paused: owned.filter((p) => !active.includes(p.id)).map((p) => p.id),
    freeSlots: FREE_PROJECTS - active.length,
    needsChoice: !chosen,
  };
}

/**
 * The plan, from `state` (api.plan(): { server, choice }) and your active
 * `projects`: { tier: 'free' | 'trial' | 'premium', unlocked, trialEndsAt,
 * trialDaysLeft, signedIn, active, paused, freeSlots, needsChoice }.
 */
export function computePlan(state, projects, now = Date.now()) {
  const server = state?.server;
  let override = null;
  try { override = localStorage.getItem(KEYS.override); } catch { /* ignore */ }
  const local = trialStart(now) + TRIAL_DAYS * DAY_MS;
  const trialEndsAt = server?.trial_ends_at > 0 ? Math.min(local, server.trial_ends_at) : local;
  let tier;
  if (override === 'free' || override === 'premium') tier = override;
  else if (server?.premium) tier = 'premium';
  else if (trialEndsAt > now) tier = 'trial';
  else tier = 'free';
  const unlocked = tier !== 'free';
  return {
    tier,
    unlocked,
    trialEndsAt,
    trialDaysLeft: tier === 'trial' ? Math.max(1, Math.ceil((trialEndsAt - now) / DAY_MS)) : 0,
    signedIn: !!server,
    ...slotsOf(projects, unlocked, state?.choice?.ids ?? null),
  };
}

/** Loads the plan state and works the plan out for `projects` (your active ones). */
export async function loadPlan(projects) {
  const state = await api.plan().catch(() => null);
  return computePlan(state, projects);
}

/** Whether `feature` (a key of FEATURES, or anything else = free) can be used. */
export const can = (plan, feature) => !!plan?.unlocked || !(feature in FEATURES);

/** How many of the free plan's slots `projects` use. */
export const slotsUsed = (projects) => projects.filter(takesSlot).length;

/** Whether one more project of yours can be added (or restored) next to `projects` (the active ones). */
export const canAddProject = (plan, projects) => can(plan, 'projects') || slotsUsed(projects) < FREE_PROJECTS;

/** Whether the timer is kept from starting on `p` (a paused project; a running one can always stop). */
export const isPaused = (plan, p) => !!p && !!plan?.paused.includes(p.id);

/** Keeps the timer on these projects (at most FREE_PROJECTS). */
export const chooseActiveProjects = (ids) => api.chooseActiveProjects(ids.slice(0, FREE_PROJECTS));

/** Moves a paused project into a free slot. Resolves to false if there's none. */
export async function activateProject(plan, id) {
  if (!plan.paused.includes(id) || plan.freeSlots < 1) return false;
  await chooseActiveProjects([...plan.active, id]);
  return true;
}
