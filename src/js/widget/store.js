// Widget state. Everything here is a copy of backend data; `refresh()`
// replaces it in one step, so a redraw never mixes fresh projects with stale
// per-day rows (which would briefly double- or under-count today).
import { api } from '../core/api.js';
import { addDays, dayKey, startOfToday } from '../core/format.js';
import { HEATMAP_FETCH_DAYS } from '../core/heatmap.js';
import { applyMoneyProfile, setOrgCurrencies } from '../core/money.js';
import { PERSONAL, validWorkspace } from '../core/orgs.js';
import { computePlan } from '../core/plan.js';

const WORKSPACE_STORAGE_KEY = 'timetrack:workspace';

export const DAILY_FETCH_DAYS = 90; // covers the longest Stats range (12 weeks)

export const state = {
  projects: [], // active projects
  archived: [], // filed projects
  dailyRows: [], // [{ day, project_id, seconds }] for the last DAILY_FETCH_DAYS days
  spans: [], // your sessions [{ project_id, start_ts, end_ts }] for the last HEATMAP_FETCH_DAYS days
  orgs: [], // your organizations, by name (api.orgs)
  sessions: [], // shared sessions you started, are in, or are asked to (api.sharedSessions)
  me: null, // your user id once signed in
  plan: computePlan(null, []), // what your plan lets you do (core/plan.js)
  // Which projects the list shows: PERSONAL or an organization's id. Kept on
  // this computer; one you're no longer in reads as PERSONAL.
  workspace: localStorage.getItem(WORKSPACE_STORAGE_KEY) || PERSONAL,
};

/** Shows PERSONAL or an organization in the Projects tab (new projects are created there too). */
export function setWorkspace(id) {
  state.workspace = id || PERSONAL;
  localStorage.setItem(WORKSPACE_STORAGE_KEY, state.workspace);
  listeners.forEach((fn) => fn());
}

const listeners = new Set();
let latestRequest = 0;

/** `fn()` runs after every refresh. */
export function onRefresh(fn) {
  listeners.add(fn);
}

export async function refresh() {
  const request = ++latestRequest;
  const today = new Date();
  const [projects, archived, dailyRows, spans, orgs, shared, planState, cloud] = await Promise.all([
    api.projects(),
    api.archivedProjects(),
    api.daily(dayKey(addDays(today, -(DAILY_FETCH_DAYS - 1))), dayKey(today)),
    api.sessionSpans(addDays(startOfToday(), -(HEATMAP_FETCH_DAYS - 1)).getTime(), Date.now()),
    api.orgs(),
    api.sharedSessions().catch(() => ({ me: null, sessions: [] })),
    api.plan().catch(() => null),
    api.cloudStatus().catch(() => null),
  ]);
  if (request !== latestRequest) return; // a newer refresh already landed
  const workspace = validWorkspace(localStorage.getItem(WORKSPACE_STORAGE_KEY) || PERSONAL, orgs);
  setOrgCurrencies(orgs); // before anything draws money
  applyMoneyProfile(cloud?.profile); // your currency and exchange rates, from the phone
  const plan = computePlan(planState, projects);
  Object.assign(state, { projects, archived, dailyRows, spans, orgs, workspace, sessions: shared.sessions, me: shared.me, plan });
  listeners.forEach((fn) => fn());
}

/** Runs a backend action, then refreshes. Errors are logged, not thrown. */
export async function act(action) {
  try {
    await action();
  } catch (err) {
    console.error(err);
    alert(String(err));
  }
  await refresh().catch((err) => console.error('refresh failed', err));
}
