import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countdownDay } from '../src/js/core/model.js';
import { computeMetrics } from '../src/js/project/metrics.js';

const today = new Date(2026, 10, 30);
const H = 3600;
const phase = (start_day, end_day, extra = {}) => ({
  id: String(start_day), kind: 'phase', start_day, end_day, estimated_hours: 0, progress: 0, spent_seconds: 0, ...extra,
});
const metrics = (project, phases, seconds = 0) => computeMetrics({
  project: { name: 'X', hourly_rate: 0, people_count: 1, ...project },
  phases, features: [], daily: seconds ? [{ day: '2026-11-02', seconds }] : [], totalSeconds: seconds,
}, today);

test('without a due date of its own, phase dates never make a project late', () => {
  // the phase's dates were filled in for you; nothing is done yet
  const m = metrics({}, [phase('2026-11-01', '2026-11-20')]);
  assert.equal(m.health, 'ok');
  assert.deepEqual(m.notes.map((n) => n.code), ['no_deadline']);
  assert.equal(m.daysLeft, null, 'no "days overdue" in the summary or the due-date tile');
});

test('with a due date you set, being behind still counts', () => {
  const m = metrics({ due_day: '2026-12-31' }, [phase('2026-11-01', '2026-12-31')]);
  assert.equal(m.health, 'behind');
  assert.ok(m.notes.some((n) => n.code === 'well_behind'));
  const late = metrics({ due_day: '2026-11-10', budget_hours: 10 }, [], 2 * H);
  assert.equal(late.health, 'behind');
  assert.ok(late.notes.some((n) => n.code === 'due_passed'));
});

test('a phase without dates does not break the metrics', () => {
  const m = metrics({}, [phase('', ''), phase(null, null, { id: 'b' })]);
  assert.equal(m.phaseRows[0].status, 'upcoming');
  assert.equal(m.health, 'ok');
});

test('countdown: your due date, else the last phase end only while ahead', () => {
  assert.equal(countdownDay('2026-11-01', '2026-12-31', today), '2026-11-01'); // yours, even if past
  assert.equal(countdownDay(null, '2026-12-31', today), '2026-12-31');
  assert.equal(countdownDay(null, '2026-11-30', today), '2026-11-30'); // today still counts
  assert.equal(countdownDay(null, '2026-11-20', today), null); // passed: no reason to be late
  assert.equal(countdownDay('', null, today), null);
});
