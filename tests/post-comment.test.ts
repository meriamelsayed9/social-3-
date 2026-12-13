import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { startContext } from './helpers.js';

let t: Awaited<ReturnType<typeof startContext>>;
type U = Awaited<ReturnType<typeof t.createUser>>;
let owner: U, commenter: U, stranger: U;

before(async () => {
  t = await startContext();
  owner = await t.createUser('owner');
  commenter = await t.createUser('commenter');
  stranger = await t.createUser('stranger');
});
after(() => t.close());

const MISSING = '0'.repeat(24);
const newPost = async (u: U, content = 'Hello') =>
  (await t.api.post('/api/posts').set(u.auth).send({ content }).expect(201)).body;
const newComment = async (u: U, postId: string, content = 'Nice') =>
  (await t.api.post(`/api/posts/${postId}/comments`).set(u.auth).send({ content }).expect(201)).body;
const getPost = (u: U, id: string) => t.api.get(`/api/posts/${id}`).set(u.auth);
const getComment = (u: U, id: string) => t.api.get(`/api/comments/${id}`).set(u.auth);
const editPost = (u: U, id: string, body: object) => t.api.patch(`/api/posts/${id}`).set(u.auth).send(body);
const editComment = (u: U, id: string, body: object) =>
  t.api.patch(`/api/comments/${id}`).set(u.auth).send(body);
const delPost = (u: U, id: string) => t.api.delete(`/api/posts/${id}`).set(u.auth);
const delComment = (u: U, id: string) => t.api.delete(`/api/comments/${id}`).set(u.auth);

describe('authentication', () => {
  it('protects all ten endpoints', async () => {
    const id = MISSING;
    for (const [method, path] of [
      ['post', '/posts'], ['get', '/posts'], ['get', `/posts/${id}`],
      ['patch', `/posts/${id}`], ['delete', `/posts/${id}`],
      ['post', `/posts/${id}/comments`], ['get', `/posts/${id}/comments`],
      ['get', `/comments/${id}`], ['patch', `/comments/${id}`], ['delete', `/comments/${id}`],
    ] as const) {
      await t.api[method](`/api${path}`).expect(401);
    }
  });
});

describe('posts', () => {
  it('creates a post for the authenticated user only', async () => {
    const post = await newPost(owner, '  First post  ');
    assert.equal(post.content, 'First post');
    assert.equal(post.owner.id, owner.id);
    assert.ok(post.createdAt && post.updatedAt);
    assert.deepEqual(Object.keys(post.owner).sort(), ['fullName', 'id', 'username']);
  });

  it('validates post data and rejects a client-supplied owner', async () => {
    const send = (body: object) => t.api.post('/api/posts').set(owner.auth).send(body);
    await send({}).expect(400);
    await send({ content: '   ' }).expect(400);
    await send({ content: 5 }).expect(400);
    await send({ content: 'x'.repeat(3001) }).expect(400);
    await send({ content: 'x', owner: stranger.id }).expect(400);
  });

  it('lists only the logged-in user’s posts, newest first and paginated', async () => {
    await newPost(owner, 'Second');
    await newPost(stranger, 'Not yours');
    const { body } = await t.api.get('/api/posts').set(owner.auth).expect(200);
    assert.equal(body.total, 2);
    assert.equal(body.posts[0].content, 'Second');
    assert.ok(body.posts.every((p: { owner: { id: string } }) => p.owner.id === owner.id));
    const page2 = await t.api.get('/api/posts?page=2&limit=1').set(owner.auth).expect(200);
    assert.equal(page2.body.posts[0].content, 'First post');
    await t.api.get(`/api/posts?owner=${stranger.id}`).set(owner.auth).expect(400);
  });

  it('gets, updates and protects a post', async () => {
    const post = await newPost(owner);
    await getPost(stranger, post.id).expect(200);
    await editPost(stranger, post.id, { content: 'hacked' }).expect(403);
    await delPost(stranger, post.id).expect(403);
    await editPost(owner, post.id, { content: 'x', owner: stranger.id }).expect(400);
    await editPost(owner, post.id, { content: 'x', _id: MISSING }).expect(400);
    await editPost(owner, post.id, {}).expect(400);
    const { body } = await editPost(owner, post.id, { content: 'Edited' }).expect(200);
    assert.equal(body.content, 'Edited');
    assert.equal(body.owner.id, owner.id);
  });

  it('handles invalid and nonexistent IDs', async () => {
    await getPost(owner, 'abc').expect(400);
    await editPost(owner, 'abc', { content: 'x' }).expect(400);
    await delPost(owner, 'abc').expect(400);
    await getPost(owner, MISSING).expect(404);
    await editPost(owner, MISSING, { content: 'x' }).expect(404);
    await delPost(owner, MISSING).expect(404);
  });

  it('deletes a post together with its comments only', async () => {
    const [doomed, kept] = [await newPost(owner), await newPost(owner)];
    const gone = await newComment(commenter, doomed.id);
    const stays = await newComment(commenter, kept.id);
    await delPost(owner, doomed.id).expect(204);
    await getPost(owner, doomed.id).expect(404);
    await getComment(commenter, gone.id).expect(404);
    await getComment(commenter, stays.id).expect(200);
    assert.equal(await mongoose.model('Comment').countDocuments({ post: doomed.id }), 0);
  });
});

describe('comments', () => {
  it('creates, lists and reads comments of one post', async () => {
    const [post, other] = [await newPost(owner), await newPost(owner)];
    const comment = await newComment(commenter, post.id);
    await newComment(commenter, other.id, 'Elsewhere');
    assert.equal(comment.owner.id, commenter.id);
    assert.equal(comment.postId, post.id);
    const { body } = await t.api.get(`/api/posts/${post.id}/comments`).set(stranger.auth).expect(200);
    assert.deepEqual(body.comments.map((c: { id: string }) => c.id), [comment.id]);
    assert.equal(body.total, 1);
    assert.equal((await getComment(stranger, comment.id).expect(200)).body.content, 'Nice');
  });

  it('validates data and IDs', async () => {
    const post = await newPost(owner);
    const send = (id: string, body: object) =>
      t.api.post(`/api/posts/${id}/comments`).set(commenter.auth).send(body);
    await send(post.id, { content: ' ' }).expect(400);
    await send(post.id, { content: 'x'.repeat(1001) }).expect(400);
    await send(post.id, { content: 'x', owner: owner.id }).expect(400);
    await send('abc', { content: 'x' }).expect(400);
    await send(MISSING, { content: 'x' }).expect(404);
    await t.api.get('/api/posts/abc/comments').set(owner.auth).expect(400);
    await t.api.get(`/api/posts/${MISSING}/comments`).set(owner.auth).expect(404);
    for (const [id, status] of [['abc', 400], [MISSING, 404]] as const) {
      await getComment(owner, id).expect(status);
      await editComment(owner, id, { content: 'x' }).expect(status);
      await delComment(owner, id).expect(status);
    }
  });

  it('lets only the comment owner update, without moving the comment', async () => {
    const post = await newPost(owner);
    const comment = await newComment(commenter, post.id);
    await editComment(owner, comment.id, { content: 'by post owner' }).expect(403);
    await editComment(stranger, comment.id, { content: 'by stranger' }).expect(403);
    await editComment(commenter, comment.id, { content: 'x', post: MISSING }).expect(400);
    await editComment(commenter, comment.id, { content: 'x', owner: owner.id }).expect(400);
    const { body } = await editComment(commenter, comment.id, { content: 'Edited' }).expect(200);
    assert.equal(body.content, 'Edited');
    assert.equal(body.postId, post.id);
    assert.equal(body.owner.id, commenter.id);
  });

  it('allows deletion by the comment owner or post owner, nobody else', async () => {
    const post = await newPost(owner);
    const own = await newComment(commenter, post.id);
    const moderated = await newComment(commenter, post.id);
    await delComment(stranger, own.id).expect(403);
    await delComment(commenter, own.id).expect(204);
    await delComment(owner, moderated.id).expect(204);
    await getComment(owner, moderated.id).expect(404);
  });
});

describe('privacy', () => {
  it('limits a private account’s posts and comments to approved followers', async () => {
    const post = await newPost(owner);
    const early = await newComment(stranger, post.id, 'before private');
    await t.api.patch('/api/users/me/settings').set(owner.auth).send({ isPrivate: true }).expect(200);

    const assertHidden = async (u: U) => {
      await getPost(u, post.id).expect(404);
      await editPost(u, post.id, { content: 'x' }).expect(404);
      await delPost(u, post.id).expect(404);
      await t.api.get(`/api/posts/${post.id}/comments`).set(u.auth).expect(404);
      await t.api.post(`/api/posts/${post.id}/comments`).set(u.auth).send({ content: 'x' }).expect(404);
      await getComment(u, early.id).expect(404);
    };
    await assertHidden(commenter);
    await t.api.post(`/api/users/${owner.id}/follow`).set(commenter.auth).expect(201);
    await assertHidden(commenter); // pending is not enough
    await t.api.post(`/api/users/me/follow-requests/${commenter.id}/accept`).set(owner.auth).expect(204);
    await getPost(commenter, post.id).expect(200);
    await newComment(commenter, post.id);
    await delComment(commenter, early.id).expect(403);

    // the author lost access: cannot read or edit, but can still remove their own comment
    await getComment(stranger, early.id).expect(404);
    await editComment(stranger, early.id, { content: 'x' }).expect(404);
    await delComment(stranger, early.id).expect(204);
  });
});
