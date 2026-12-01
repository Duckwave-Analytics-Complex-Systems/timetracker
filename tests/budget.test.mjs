import assert from 'node:assert/strict';
import { test } from 'node:test';
import { budgetHours, earned, effectiveRate, pricePerHour } from '../src/js/core/model.js';
import { computeMetrics } from '../src/js/project/metrics.js';
import { memberTableHtml } from '../src/js/project/blocks.js';

const H = 3600;
const base = { hourly_rate: 0, people_count: 1, shared: false, total_seconds: 0, archived: false };

test('budget in hours: its own, else a total cost at its rate (times people)', () => {
  assert.equal(budgetHours({ ...base, budget_hours: 40, budget_amount: 999, hourly_rate: 50 }), 40);
  assert.equal(budgetHours({ ...base, budget_amount: 2000, hourly_rate: 50 }), 40);
  assert.equal(budgetHours({ ...base, budget_amount: 2000, hourly_rate: 50, people_count: 2 }), 20);
  // a shared project's hours come from each person: no multiplier
  assert.equal(budgetHours({ ...base, budget_amount: 2000, hourly_rate: 50, people_count: 2, shared: true }), 40);
  assert.equal(budgetHours({ ...base, budget_amount: 2000 }), null); // no rate
  assert.equal(budgetHours(base), null);
});

test('a price without a rate: earned once ended, and per hour so far', () => {
  const p = { ...base, budget_amount: 2000 };
  assert.equal(earned(p, 50 * H), null); // still running: not earned yet
  assert.equal(earned({ ...p, archived: true }, 50 * H), 2000);
  assert.equal(effectiveRate({ ...p, archived: true }, 50 * H), 40);
  assert.equal(pricePerHour(p, 50 * H), 40);
  assert.equal(pricePerHour(p, 0), null);
  assert.equal(pricePerHour({ ...p, hourly_rate: 50 }, 50 * H), null); // billed by the hour
  // the final payment still wins
  assert.equal(earned({ ...p, archived: true, final_payment: 1800 }, 50 * H), 1800);
});

test('metrics: a cost budget becomes hours, and comes as money too', () => {
  const project = { ...base, budget_amount: 2000, hourly_rate: 50, start_day: null, due_day: null };
  const m = computeMetrics({ project, phases: [], features: [], daily: [], totalSeconds: 10 * H }, new Date(2026, 10, 30));
  assert.equal(m.budgetH, 40);
  assert.equal(m.budgetSource, 'cost');
  assert.deepEqual(m.budgetCost, { budget: 2000, spent: 500 });
  assert.equal(m.budgetUsed, 0.25);

  const phases = [{ id: 'a', kind: 'phase', estimated_hours: 30, progress: 0, spent_seconds: 0, start_day: '2026-11-01', end_day: '2026-11-30' }];
  const byPhases = computeMetrics({ project: { ...base }, phases, features: [], daily: [], totalSeconds: 0 }, new Date(2026, 10, 30));
  assert.equal(byPhases.budgetSource, 'phases');
  assert.equal(byPhases.budgetCost, null);
});

test('hours by person show a cost with a rate', () => {
  const members = [{ user_id: 'u', display_name: 'Ana', role: 'owner', seconds: 2 * H, is_me: true }];
  assert.ok(memberTableHtml(members, 2 * H, { project: { ...base, hourly_rate: 50, shared: true } }).includes('100'));
  assert.ok(!memberTableHtml(members, 2 * H).includes('<th class="num">Cost</th>'));
});
