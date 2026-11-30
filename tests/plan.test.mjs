import { test } from 'node:test';
import assert from 'node:assert/strict';

// core/plan.js reaches the backend through core/tauri.js: stand in for both.
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const calls = [];
globalThis.window = {
  __TAURI__: {
    core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return null; } },
    event: { listen: () => {} },
    window: { getCurrentWindow: () => ({}) },
    dialog: {},
    fs: {},
    app: { getVersion: async () => '' },
  },
};
const plan = await import('../src/js/core/plan.js');

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const P = (id, extra = {}) => ({ id, archived: false, is_owner: true, managed_only: false, is_running: false, last_used_at: 0, created_at: 0, ...extra });
const projects = [P('a', { last_used_at: 5 }), P('b', { last_used_at: 4 }), P('c', { last_used_at: 3 }), P('d', { last_used_at: 9 }), P('e', { last_used_at: 1 })];
const lapsed = { server: { trial_ends_at: NOW - DAY, premium: false, active_projects: null }, choice: null };

test('the trial runs from first launch, or the account, whichever ends first', () => {
  mem.clear();
  let p = plan.computePlan(null, projects, NOW);
  assert.equal(p.tier, 'trial');
  assert.equal(p.trialDaysLeft, 30);
  assert.equal(p.signedIn, false);
  assert.deepEqual(p.paused, []);
  p = plan.computePlan({ server: { trial_ends_at: NOW + 2 * DAY, premium: false }, choice: null }, projects, NOW);
  assert.equal(p.trialDaysLeft, 2);
  assert.equal(p.signedIn, true);
  // Days later on this computer: still the first launch's 30 days.
  assert.equal(plan.computePlan(null, projects, NOW + 10 * DAY).trialDaysLeft, 20);
});

test('after the trial the three last used keep the timer, until a choice', () => {
  const p = plan.computePlan(lapsed, projects, NOW);
  assert.equal(p.tier, 'free');
  assert.deepEqual([...p.active].sort(), ['a', 'b', 'd']);
  assert.deepEqual([...p.paused].sort(), ['c', 'e']);
  assert.equal(p.needsChoice, true);
  assert.equal(plan.isPaused(p, { id: 'e' }), true);
  assert.equal(plan.canAddProject(p, projects), false);
  assert.equal(plan.can(p, 'stats.heatmap'), false);
  assert.equal(plan.can(p, 'anything else'), true);
  // A running one comes first.
  const running = projects.map((x) => (x.id === 'e' ? { ...x, is_running: true } : x));
  assert.ok(plan.computePlan(lapsed, running, NOW).active.includes('e'));
});

test("others' projects, managed-only and filed ones take no slot", () => {
  const p = plan.computePlan(lapsed, [P('x', { is_owner: false }), P('y', { managed_only: true }), P('z', { archived: true }), P('w')], NOW);
  assert.deepEqual(p.paused, []);
  assert.equal(p.freeSlots, 2);
});

test("the account's choice applies, and a filed one frees its slot", async () => {
  let p = plan.computePlan({ ...lapsed, choice: { ids: ['c', 'e', 'a'], pending: false } }, projects, NOW);
  assert.equal(p.needsChoice, false);
  assert.deepEqual([...p.paused].sort(), ['b', 'd']);
  assert.equal(await plan.activateProject(p, 'b'), false, 'no free slot');

  const filed = projects.filter((x) => x.id !== 'c');
  p = plan.computePlan({ ...lapsed, choice: { ids: ['c', 'e', 'a'] } }, filed, NOW);
  assert.equal(p.freeSlots, 1);
  calls.length = 0;
  assert.equal(await plan.activateProject(p, 'd'), true);
  assert.deepEqual(calls, [['choose_active_projects', { ids: ['a', 'e', 'd'] }]]);
});

test('Premium, from the account, unlocks everything', () => {
  const p = plan.computePlan({ server: { trial_ends_at: NOW - DAY, premium: true }, choice: { ids: ['a'] } }, projects, NOW);
  assert.equal(p.tier, 'premium');
  assert.deepEqual(p.paused, []);
  assert.equal(plan.can(p, 'report'), true);
  assert.equal(plan.canAddProject(p, projects), true);
});

test('the developer override shows a plan as it would be', () => {
  localStorage.setItem('timetrack:plan-override', 'free');
  assert.equal(plan.computePlan(null, projects, NOW).tier, 'free');
  localStorage.setItem('timetrack:plan-override', 'premium');
  assert.equal(plan.computePlan(lapsed, projects, NOW).tier, 'premium');
  localStorage.removeItem('timetrack:plan-override');
});
