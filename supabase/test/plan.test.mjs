import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, as, fails, U } from './pglite-harness.mjs';

// The free plan's rules on the server (schema.sql, "plan"): which projects
// keep the timer, the choice shared by every device, and push_timer refusing
// to start a paused project.

const DAY = "interval '1 day'";

/** a's trial ended yesterday; a owns p1..p5, used most recently in reverse order (p5 last). */
async function setup() {
  const db = await fresh({ users: 'ab' });
  await db.query(`update auth.users set created_at = now() - 31 * ${DAY} where id = $1`, [U('a')]);
  for (let i = 1; i <= 5; i++) {
    await as(db, 'a', `insert into projects (id, name, created_at) values ($1, $1, $2)`, [`p${i}`, i]);
    await as(db, 'a', `insert into time_entries (id, project_id, start_ts, end_ts, seconds) values ($1, $2, $3, $4, 60)`,
      [`p${i}@${i}`, `p${i}`, i * 1000, i * 1000 + 60_000]);
  }
  return db;
}

const plan = async (db, c = 'a') => (await as(db, c, 'select * from my_plan()'))[0];
const paused = async (db, id, c = 'a') => (await as(db, c, 'select project_paused($1) as p', [id]))[0].p;
const start = (db, id, at, c = 'a') =>
  as(db, c, `select project_id, running from push_timer('start', $1, null, $2, null, 'dev')`, [id, at]);

test('during the trial nothing is paused', async () => {
  const db = await setup();
  await db.query(`update auth.users set created_at = now() where id = $1`, [U('a')]);
  for (let i = 1; i <= 5; i++) assert.equal(await paused(db, `p${i}`), false);
  const p = await plan(db);
  assert.equal(p.premium, false);
  assert.equal(p.active_projects, null);
});

test('on the free plan, until a choice, the last used three keep the timer', async () => {
  const db = await setup();
  assert.deepEqual(
    (await Promise.all(['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => paused(db, id)))),
    [true, true, false, false, false]);
  // push_timer leaves the row alone for a paused project, starts an active one.
  assert.deepEqual(await start(db, 'p1', 10_000), [{ project_id: null, running: false }]);
  assert.deepEqual(await start(db, 'p5', 10_000), [{ project_id: 'p5', running: true }]);
});

test('the choice is shared and paused ones only move into a freed slot', async () => {
  const db = await setup();
  assert.deepEqual((await as(db, 'a', `select choose_active_projects(array['p1', 'p2', 'p3'])`))[0].choose_active_projects, ['p1', 'p2', 'p3']);
  assert.deepEqual((await plan(db)).active_projects, ['p1', 'p2', 'p3']);
  assert.equal(await paused(db, 'p1'), false);
  assert.equal(await paused(db, 'p5'), true);

  // Swapping an active one for a paused one is refused.
  assert.match(await fails(db, 'a', `select choose_active_projects(array['p1', 'p2', 'p5'])`), /free slot/);
  // Filing p3 frees its slot; p5 can take it.
  await as(db, 'a', `update projects set archived = true where id = 'p3'`);
  await as(db, 'a', `select choose_active_projects(array['p1', 'p2', 'p5'])`);
  assert.equal(await paused(db, 'p5'), false);
  assert.equal(await paused(db, 'p4'), true);
  assert.equal(await paused(db, 'p3'), false, 'a filed project never counts');
});

test('the choice keeps only your own projects, three at most', async () => {
  const db = await setup();
  await as(db, 'b', `insert into projects (id, name) values ('b1', 'B1')`);
  const [{ choose_active_projects: kept }] = await as(db, 'a', `select choose_active_projects(array['b1', 'p4', 'p1', 'p2', 'p3'])`);
  assert.deepEqual(kept, ['p4', 'p1', 'p2']);
  // Someone else's projects are never paused for you.
  assert.equal(await paused(db, 'b1'), false);
});

test('Premium unlocks everything, and a refund asks for a new choice', async () => {
  const db = await setup();
  await as(db, 'a', `select choose_active_projects(array['p1', 'p2', 'p3'])`);
  await db.query(`insert into entitlements (user_id, source) values ($1, 'manual')`, [U('a')]);
  assert.equal((await plan(db)).premium, true);
  assert.equal(await paused(db, 'p5'), false);
  // Refunded: the old choice is from before, so it no longer counts.
  await db.query(`update entitlements set revoked_at = now() where user_id = $1`, [U('a')]);
  assert.equal((await plan(db)).premium, false);
  assert.equal((await plan(db)).active_projects, null);
  assert.equal(await paused(db, 'p5'), false, 'back to the last used');
  assert.equal(await paused(db, 'p1'), true);
});

test('joining a shared session on a paused project is refused', async () => {
  const db = await setup();
  for (const c of 'ab') await as(db, c, 'select ensure_profile()');
  const [{ share_code: code }] = await as(db, 'a', 'select share_code from ensure_profile()');
  await as(db, 'b', `insert into projects (id, name) values ('b1', 'B1')`);
  await as(db, 'b', `select add_member('b1', $1)`, [code]);
  // b's project isn't one of a's slots: a can join.
  await as(db, 'b', `select push_timer('start', 'b1', null, 1000, null, 'dev')`);
  await as(db, 'a', `select push_timer('start', 'p5', null, 900, null, 'dev')`); // a is busy, so asked
  const [{ share_session: sid }] = await as(db, 'b', `select share_session('b1', array[$1::uuid])`, [U('a')]);
  await as(db, 'a', `select join_session($1, 2000, 'dev')`, [sid]);

  // a's own paused project, shared with b: b's session on it can't take a in.
  const [{ share_code: bcode }] = await as(db, 'b', 'select share_code from ensure_profile()');
  await as(db, 'a', `select add_member('p1', $1)`, [bcode]);
  await as(db, 'a', `select push_timer('start', 'p5', null, 3000, null, 'dev')`);
  await as(db, 'b', `select push_timer('start', 'p1', null, 4000, null, 'dev')`);
  const [{ share_session: sid2 }] = await as(db, 'b', `select share_session('p1', array[$1::uuid])`, [U('a')]);
  assert.match(await fails(db, 'a', `select join_session($1, 5000, 'dev')`, [sid2]), /paused/);
});
