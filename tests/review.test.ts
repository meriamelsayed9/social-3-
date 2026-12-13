import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { startContext } from './helpers.js';

let t: Awaited<ReturnType<typeof startContext>>;
type U = Awaited<ReturnType<typeof t.createUser>>;
let ann: U, ben: U;

before(async () => {
  t = await startContext();
  ann = await t.createUser('ann');
  ben = await t.createUser('ben');
});
after(() => t.close());

const newPost = async (content = 'Hello') =>
  (await t.api.post('/api/posts').set(ann.auth).send({ content }).expect(201)).body;
const newComment = async (postId: string) =>
  (await t.api.post(`/api/posts/${postId}/comments`).set(ben.auth).send({ content: 'Hi' }).expect(201))
    .body;
const removePost = (id: string) => mongoose.model('Post').collection.deleteOne({ _id: new mongoose.Types.ObjectId(id) });

describe('request size', () => {
  it('accepts a maximum-length post from a client that escapes non-ASCII text', async () => {
    const body = `{"content":"${'\\u0645'.repeat(3000)}"}`;
    await t.api.post('/api/posts').set(ann.auth).set('Content-Type', 'application/json').send(body).expect(201);
  });
});

describe('concurrent changes', () => {
  // create() does not go through the mockable save(), so it needs its own hook
  const beforeCreate = (ctx: it.TestContext, name: string, interfere: () => Promise<unknown>) => {
    const model = mongoose.model(name);
    const original = model.create;
    const mocked = ctx.mock.method(model, 'create', async function (...args: unknown[]) {
      await interfere();
      return original.apply(model, args as never);
    });
    return mocked.mock;
  };

  // runs `interfere` right before the next save, to force the race deterministically
  const beforeSave = (ctx: it.TestContext, model: string, interfere: () => Promise<unknown>) => {
    const proto = mongoose.model(model).prototype;
    const original = proto.save;
    ctx.mock.method(proto, 'save', async function (this: unknown, ...args: unknown[]) {
      await interfere();
      return original.apply(this, args);
    });
  };

  it('returns 404 when a post is deleted during an update', async (ctx) => {
    const post = await newPost();
    beforeSave(ctx, 'Post', () => removePost(post.id));
    await t.api.patch(`/api/posts/${post.id}`).set(ann.auth).send({ content: 'x' }).expect(404);
  });

  it('returns 404 when a comment is deleted during an update', async (ctx) => {
    const comment = await newComment((await newPost()).id);
    beforeSave(ctx, 'Comment', () => mongoose.model('Comment').collection.deleteMany({}));
    await t.api.patch(`/api/comments/${comment.id}`).set(ben.auth).send({ content: 'x' }).expect(404);
  });

  it('leaves no orphan when a post is deleted during a new comment', async (ctx) => {
    const post = await newPost();
    const create = beforeCreate(ctx, 'Comment', () => removePost(post.id));
    await t.api.post(`/api/posts/${post.id}/comments`).set(ben.auth).send({ content: 'x' }).expect(404);
    assert.equal(create.callCount(), 1);
    assert.equal(await mongoose.model('Comment').countDocuments({ post: post.id }), 0);
  });

  it('does not leave a request pending if the account goes public mid-follow', async (ctx) => {
    await t.api.patch('/api/users/me/settings').set(ann.auth).send({ isPrivate: true }).expect(200);
    const create = beforeCreate(ctx, 'Follow', () =>
      t.api.patch('/api/users/me/settings').set(ann.auth).send({ isPrivate: false }),
    );
    const res = await t.api.post(`/api/users/${ann.id}/follow`).set(ben.auth).expect(201);
    assert.equal(create.callCount(), 1);
    assert.equal(res.body.followStatus, 'accepted');
  });
});

describe('list queries', () => {
  it('loads authors in one query, however many items there are', async () => {
    const post = await newPost();
    for (let i = 0; i < 5; i++) {
      await newPost();
      await newComment(post.id);
    }
    for (const path of ['/api/posts', `/api/posts/${post.id}/comments`]) {
      let userQueries = 0;
      mongoose.set('debug', (collection: string) => void (collection === 'users' && userQueries++));
      const res = await t.api.get(path).set(ann.auth).expect(200);
      mongoose.set('debug', false);
      assert.ok((res.body.posts ?? res.body.comments).length >= 4);
      assert.ok(userQueries <= 2, `${path}: ${userQueries} user queries`);
    }
  });
});
