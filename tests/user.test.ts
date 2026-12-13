import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startContext } from './helpers.js';

let t: Awaited<ReturnType<typeof startContext>>;
type U = Awaited<ReturnType<typeof t.createUser>>;
let ann: U, ben: U, cat: U, dan: U;

before(async () => {
  t = await startContext();
  ann = await t.createUser('ann', 'Ann Smith');
  ben = await t.createUser('ben', 'Ben Stone');
  cat = await t.createUser('cat', 'Cat Jones');
  dan = await t.createUser('dan', 'Dan Brown');
});
after(() => t.close());

const profile = async (viewer: U, target: U) =>
  (await t.api.get(`/api/users/${target.id}`).set(viewer.auth).expect(200)).body;
const follow = (a: U, b: U) => t.api.post(`/api/users/${b.id}/follow`).set(a.auth);
const unfollow = (a: U, b: U) => t.api.delete(`/api/users/${b.id}/follow`).set(a.auth);
const settings = (u: U, body: object) => t.api.patch('/api/users/me/settings').set(u.auth).send(body);
const suggest = async (u: U, query = '') =>
  (await t.api.get(`/api/users/suggestions${query}`).set(u.auth).expect(200)).body.users;
const search = async (u: U, q: string) =>
  (await t.api.get('/api/users/search').query({ q }).set(u.auth).expect(200)).body;

describe('profiles', () => {
  it('retrieves and updates, without leaking secrets', async () => {
    const res = await t.api
      .patch('/api/users/me')
      .set(ann.auth)
      .send({ bio: 'Hello', fullName: 'Ann S. Smith' })
      .expect(200);
    assert.equal(res.body.bio, 'Hello');
    assert.equal(res.body.passwordHash, undefined);
    const seen = await profile(ben, ann);
    assert.equal(seen.fullName, 'Ann S. Smith');
    assert.equal(seen.email, undefined);
  });

  it('validates updates', async () => {
    const patch = (body: object) => t.api.patch('/api/users/me').set(ann.auth).send(body);
    await patch({}).expect(400);
    await patch({ email: 'new@example.com' }).expect(400);
    await patch({ emailVerified: false }).expect(400);
    await patch({ username: 'ben' }).expect(409);
    await t.api.get('/api/users/not-an-id').set(ann.auth).expect(400);
    await t.api.get(`/api/users/${'0'.repeat(24)}`).set(ann.auth).expect(404);
  });
});

describe('follow and unfollow', () => {
  it('follows a public account once and unfollows it', async () => {
    assert.equal((await follow(ann, ben).expect(201)).body.followStatus, 'accepted');
    await follow(ann, ben).expect(409);
    await follow(ann, ann).expect(400);
    assert.equal((await profile(ann, ben)).followersCount, 1);
    await unfollow(ann, ben).expect(204);
    await unfollow(ann, ben).expect(404);
    assert.equal((await profile(ann, ben)).followersCount, 0);
  });
});

describe('settings and private profiles', () => {
  it('reads and updates settings; showEmail controls email visibility', async () => {
    const res = await t.api.get('/api/users/me/settings').set(cat.auth).expect(200);
    assert.deepEqual(res.body, { isPrivate: false, showEmail: false, showInSuggestions: true });
    await settings(cat, {}).expect(400);
    await settings(cat, { isPrivate: 'yes' }).expect(400);
    await settings(cat, { showEmail: true }).expect(200);
    assert.equal((await profile(ann, cat)).email, cat.email);
  });

  it('hides a private profile until the follow request is accepted', async () => {
    await t.api.patch('/api/users/me').set(cat.auth).send({ bio: 'secret' }).expect(200);
    await settings(cat, { isPrivate: true }).expect(200);

    const assertHidden = async () => {
      const seen = await profile(ann, cat);
      for (const key of ['bio', 'email', 'followersCount', 'followingCount']) {
        assert.equal(seen[key], undefined, key);
      }
    };
    await assertHidden();
    assert.equal((await follow(ann, cat).expect(201)).body.followStatus, 'pending');
    await assertHidden();

    const list = await t.api.get('/api/users/me/follow-requests').set(cat.auth).expect(200);
    assert.equal(list.body.requests[0].id, ann.id);
    // only the owner of the account can approve
    await t.api.post(`/api/users/me/follow-requests/${ann.id}/accept`).set(ben.auth).expect(404);
    await t.api.post(`/api/users/me/follow-requests/${ann.id}/accept`).set(cat.auth).expect(204);
    assert.equal((await profile(ann, cat)).bio, 'secret');
    assert.equal((await profile(ben, cat)).bio, undefined);

    await unfollow(ann, cat).expect(204);
    await assertHidden();
  });

  it('rejects and cancels requests', async () => {
    await follow(ben, cat).expect(201);
    await t.api.delete(`/api/users/me/follow-requests/${ben.id}`).set(cat.auth).expect(204);
    assert.equal((await profile(ben, cat)).followStatus, 'none');
    await follow(ben, cat).expect(201);
    await unfollow(ben, cat).expect(204);
    const list = await t.api.get('/api/users/me/follow-requests').set(cat.auth).expect(200);
    assert.equal(list.body.requests.length, 0);
  });

  it('accepts pending requests when the account goes public', async () => {
    await follow(dan, cat).expect(201);
    await settings(cat, { isPrivate: false }).expect(200);
    assert.equal((await profile(dan, cat)).followStatus, 'accepted');
    await unfollow(dan, cat).expect(204);
  });
});

describe('search and suggestions', () => {
  it('searches by username or name prefix, excluding self', async () => {
    assert.deepEqual((await search(ann, 'BE')).users.map((u: { id: string }) => u.id), [ben.id]);
    assert.equal((await search(ann, 'jones')).users[0].id, cat.id);
    assert.equal((await search(ann, 'ann')).total, 0);
    assert.equal((await search(ann, '.*')).total, 0); // regex input is escaped
    assert.equal((await search(ann, 'ben')).users[0].email, undefined);
    await t.api.get('/api/users/search').set(ann.auth).expect(400);
    await t.api.get('/api/users/search?q=a&limit=500').set(ann.auth).expect(400);
  });

  it('ranks friends-of-friends first and respects opt-out', async () => {
    await follow(ann, ben).expect(201);
    await follow(ben, dan).expect(201);
    const users = await suggest(ann);
    assert.equal(users[0].id, dan.id);
    assert.equal(users[0].mutualCount, 1);
    const ids = users.map((u: { id: string }) => u.id);
    assert.ok(ids.includes(cat.id));
    assert.ok(!ids.includes(ann.id) && !ids.includes(ben.id));
    assert.equal((await suggest(ann, '?limit=1')).length, 1);

    await settings(dan, { showInSuggestions: false }).expect(200);
    assert.ok(!(await suggest(ann)).some((u: { id: string }) => u.id === dan.id));
  });
});
