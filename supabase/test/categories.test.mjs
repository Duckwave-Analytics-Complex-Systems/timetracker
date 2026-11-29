import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fresh, as, U } from './pglite-harness.mjs';

// a owns a project shared with b; c is an outsider.
async function setup() {
  const db = await fresh({ users: 'abc' });
  for (const c of 'abc') await as(db, c, 'select ensure_profile()');
  await as(db, 'a', `insert into projects (id, name) values ('p1', 'P1')`);
  const [{ share_code: code }] = await as(db, 'b', 'select share_code from ensure_profile()');
  await as(db, 'a', `select add_member('p1', $1)`, [code]);
  return db;
}

test('categories and project categories are private to each person', async () => {
  const db = await setup();
  await as(db, 'a', `insert into categories (id, name, color) values ('ca', 'Clients', 1)`);
  await as(db, 'b', `insert into categories (id, name, color) values ('cb', 'Studio', 2)`);
  await as(db, 'a', `insert into project_categories (id, project_id, category_id) values ($1, 'p1', 'ca')`, [`p1:${U('a')}`]);
  await as(db, 'b', `insert into project_categories (id, project_id, category_id) values ($1, 'p1', 'cb')`, [`p1:${U('b')}`]);

  assert.deepEqual((await as(db, 'a', 'select id from categories')).map((r) => r.id), ['ca']);
  assert.deepEqual((await as(db, 'b', 'select id from categories')).map((r) => r.id), ['cb']);
  assert.equal((await as(db, 'c', 'select * from categories')).length, 0);
  // Same shared project, each under their own category.
  assert.deepEqual((await as(db, 'a', 'select category_id from project_categories')).map((r) => r.category_id), ['ca']);
  assert.deepEqual((await as(db, 'b', 'select category_id from project_categories')).map((r) => r.category_id), ['cb']);

  // Nobody writes someone else's rows.
  await as(db, 'c', `update categories set name = 'x'`);
  await as(db, 'c', `update project_categories set category_id = null`);
  assert.equal((await db.query(`select name from categories where id = 'ca'`)).rows[0].name, 'Clients');
  assert.equal((await db.query(`select count(*)::int n from project_categories where category_id is not null`)).rows[0].n, 2);
  await assert.rejects(as(db, 'c', `insert into categories (id, user_id, name) values ('cx', $1, 'x')`, [U('a')]));
});

test('upserting only category_id keeps the row, and updated_at moves for the pull', async () => {
  const db = await setup();
  const id = `p1:${U('a')}`;
  await as(db, 'a', `insert into project_categories (id, project_id, category_id) values ($1, 'p1', 'ca')`, [id]);
  const [{ updated_at: before }] = await as(db, 'a', 'select updated_at from project_categories');
  await as(db, 'a', `insert into project_categories (id, project_id, category_id, deleted) values ($1, 'p1', null, false)
                     on conflict (id) do update set category_id = excluded.category_id, deleted = excluded.deleted`, [id]);
  const [row] = await as(db, 'a', 'select * from project_categories');
  assert.equal(row.category_id, null);
  assert.equal(row.user_id, U('a'));
  assert.ok(row.updated_at > before);
});

test('deleting a category leaves its projects uncategorized', async () => {
  const db = await setup();
  await as(db, 'a', `insert into categories (id, name) values ('ca', 'Clients')`);
  await as(db, 'b', `insert into categories (id, name) values ('cb', 'Studio')`);
  await as(db, 'a', `insert into project_categories (id, project_id, category_id) values ($1, 'p1', 'ca')`, [`p1:${U('a')}`]);
  await as(db, 'b', `insert into project_categories (id, project_id, category_id) values ($1, 'p1', 'cb')`, [`p1:${U('b')}`]);
  await as(db, 'a', `update categories set deleted = true where id = 'ca'`);
  assert.equal((await as(db, 'a', 'select category_id from project_categories'))[0].category_id, null);
  assert.equal((await as(db, 'b', 'select category_id from project_categories'))[0].category_id, 'cb', "b's untouched");
});

test('they go with the account', async () => {
  const db = await setup();
  await as(db, 'a', `insert into categories (id, name) values ('ca', 'Clients')`);
  await as(db, 'a', `insert into project_categories (id, project_id, category_id) values ($1, 'p1', 'ca')`, [`p1:${U('a')}`]);
  await as(db, 'a', 'select delete_my_account()');
  assert.equal((await db.query('select count(*)::int n from categories')).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int n from project_categories')).rows[0].n, 0);
});
