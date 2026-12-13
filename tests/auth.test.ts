import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { PASSWORD, startContext } from './helpers.js';

let t: Awaited<ReturnType<typeof startContext>>;
before(async () => (t = await startContext()));
after(() => t.close());

const account = { username: 'alice', fullName: 'Alice A', email: 'alice@example.com', password: PASSWORD };
const refresh = (refreshToken: string) => t.api.post('/api/auth/refresh').send({ refreshToken });
const me = (token: string) => t.api.get('/api/users/me').set('Authorization', `Bearer ${token}`);
const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

describe('registration and email verification', () => {
  it('rejects invalid input and unknown fields', async () => {
    await t.api.post('/api/auth/register').send({ ...account, password: 'short' }).expect(400);
    await t.api.post('/api/auth/register').send({ ...account, email: 'bad' }).expect(400);
    await t.api.post('/api/auth/register').send({ ...account, emailVerified: true }).expect(400);
    await t.api.post('/api/auth/register').set('Content-Type', 'application/json').send('{bad').expect(400);
  });

  it('registers, blocks unverified login, then verifies with the emailed code', async () => {
    await t.api.post('/api/auth/register').send(account).expect(201);
    const stored = await mongoose.model('User').findOne({ email: account.email }).select('+passwordHash');
    assert.ok(stored.passwordHash.startsWith('$2'));
    await t.login(account.email).expect(403);
    const code = await t.otpFor(account.email);
    await t.api.post('/api/auth/verify-email').send({ email: account.email, code: wrong(code) }).expect(400);
    await t.api.post('/api/auth/verify-email').send({ email: account.email, code }).expect(200);
    await t.api.post('/api/auth/verify-email').send({ email: account.email, code }).expect(400);
  });

  it('rejects duplicates', async () => {
    await t.api.post('/api/auth/register').send(account).expect(409);
  });

  it('resends codes, expires them and limits guesses', async () => {
    const email = 'bob@example.com';
    await t.api.post('/api/auth/register').send({ ...account, username: 'bob', email }).expect(201);
    await t.otpFor(email);
    const verify = (code: string) => t.api.post('/api/auth/verify-email').send({ email, code });
    const resend = async () => {
      await t.api.post('/api/auth/resend-verification').send({ email }).expect(200);
      return t.otpFor(email);
    };

    let code = await resend();
    for (let i = 0; i < 5; i++) await verify(wrong(code)).expect(400);
    await verify(code).expect(400); // locked after 5 attempts

    code = await resend();
    await mongoose.model('Otp').updateMany({}, { expiresAt: new Date(0) });
    await verify(code).expect(400);

    await verify(await resend()).expect(200);
  });
});

describe('login, sessions, refresh and revocation', () => {
  it('issues an access and refresh token pair', async () => {
    await t.login(account.email, 'Wrongpass1').expect(401);
    await t.login('nobody@example.com').expect(401);
    const { body } = await t.login(account.email).expect(200);
    assert.ok(body.accessToken && body.refreshToken);
    await me(body.accessToken).expect(200);
    await me(body.refreshToken).expect(401); // wrong token type
    await refresh(body.accessToken).expect(401);
  });

  it('rejects missing, forged and expired access tokens', async () => {
    await t.api.get('/api/users/me').expect(401);
    const forged = jwt.sign({ sub: 'x', sid: 'y' }, 'z'.repeat(40), { issuer: 'social-app' });
    await me(forged).expect(401);
    const expired = jwt.sign({ sub: 'x', sid: 'y', exp: 1 }, 'a'.repeat(40), { issuer: 'social-app' });
    await me(expired).expect(401);
  });

  it('rotates refresh tokens and revokes the session on reuse', async () => {
    const first = (await t.login(account.email).expect(200)).body;
    const second = (await refresh(first.refreshToken).expect(200)).body;
    assert.notEqual(second.refreshToken, first.refreshToken);
    await me(second.accessToken).expect(200);
    await refresh(first.refreshToken).expect(401);
    await refresh(second.refreshToken).expect(401);
    await me(second.accessToken).expect(401);
  });

  it('logs out one session, a chosen session, and all sessions', async () => {
    const [a, b, c] = [
      (await t.login(account.email)).body,
      (await t.login(account.email)).body,
      (await t.login(account.email)).body,
    ];
    const bearer = (s: { accessToken: string }) => ({ Authorization: `Bearer ${s.accessToken}` });

    await t.api.post('/api/auth/logout').set(bearer(a)).expect(204);
    await me(a.accessToken).expect(401);
    await refresh(a.refreshToken).expect(401);
    await me(b.accessToken).expect(200);

    const sid = (jwt.decode(c.accessToken) as { sid: string }).sid;
    const { body } = await t.api.get('/api/auth/sessions').set(bearer(b)).expect(200);
    assert.ok(body.sessions.some((s: { id: string }) => s.id === sid));
    await t.api.delete(`/api/auth/sessions/${sid}`).set(bearer(b)).expect(204);
    await me(c.accessToken).expect(401);

    await t.api.post('/api/auth/logout-all').set(bearer(b)).expect(204);
    await me(b.accessToken).expect(401);
    await refresh(b.refreshToken).expect(401);
  });

  it('cannot revoke another user’s session', async () => {
    const carol = await t.createUser('carol');
    const alice = (await t.login(account.email)).body;
    const sid = (jwt.decode(alice.accessToken) as { sid: string }).sid;
    await t.api.delete(`/api/auth/sessions/${sid}`).set(carol.auth).expect(404);
    await me(alice.accessToken).expect(200);
  });
});

describe('password reset', () => {
  it('gives the same answer for unknown emails and sends nothing', async () => {
    const known = await t.api.post('/api/auth/forgot-password').send({ email: account.email }).expect(200);
    await t.otpFor(account.email);
    const unknown = await t.api.post('/api/auth/forgot-password').send({ email: 'no@example.com' }).expect(200);
    assert.deepEqual(known.body, unknown.body);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(t.inbox.length, 0);
  });

  it('resets once with a valid code and revokes existing sessions', async () => {
    const old = (await t.login(account.email)).body;
    await t.api.post('/api/auth/forgot-password').send({ email: account.email }).expect(200);
    const code = await t.otpFor(account.email);
    const reset = (c: string, newPassword = 'NewPassw0rd') =>
      t.api.post('/api/auth/reset-password').send({ email: account.email, code: c, newPassword });
    await reset(wrong(code)).expect(400);
    await reset(code, 'weak').expect(400);
    await reset(code).expect(200);
    await reset(code).expect(400);
    await me(old.accessToken).expect(401);
    await refresh(old.refreshToken).expect(401);
    await t.login(account.email).expect(401);
    await t.login(account.email, 'NewPassw0rd').expect(200);
  });
});

describe('Google Sign-In (simulated Google endpoints)', () => {
  const claims = { sub: 'g-1', email: 'gina@example.com', email_verified: true, name: 'Gina G' };

  it('redirects with state and PKCE', async () => {
    const res = await t.api.get('/api/auth/google').expect(302);
    const url = new URL(res.headers.location!);
    assert.equal(url.hostname, 'accounts.google.com');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('state'));
  });

  it('creates an account once and returns working tokens', async () => {
    const first = await t.googleSignIn(claims);
    assert.equal(first.status, 200);
    const a = await me(first.body.accessToken).expect(200);
    const second = await t.googleSignIn(claims);
    const b = await me(second.body.accessToken).expect(200);
    assert.equal(a.body.id, b.body.id);
    await t.login(claims.email).expect(401); // no password on Google accounts
  });

  it('rejects bad state, bad code and unverified Google emails', async () => {
    await t.api.get('/api/auth/google/callback?code=x&state=y').expect(400);
    const start = await t.api.get('/api/auth/google');
    const cookies = (start.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]);
    const state = new URL(start.headers.location!).searchParams.get('state');
    await t.api
      .get(`/api/auth/google/callback?code=nope&state=${state}`)
      .set('Cookie', cookies.join('; '))
      .expect(401);
    const res = await t.googleSignIn({ ...claims, sub: 'g-2', email: 'x@example.com', email_verified: false });
    assert.equal(res.status, 401);
  });

  it('links a verified account and keeps its password', async () => {
    const carol = await t.createUser('carol2');
    const res = await t.googleSignIn({ ...claims, sub: 'g-3', email: carol.email });
    const body = (await me(res.body.accessToken).expect(200)).body;
    assert.equal(body.id, carol.id);
    await t.login(carol.email).expect(200);
  });

  it('drops the password of an unverified account when linking', async () => {
    const email = 'victim@example.com';
    await t.api.post('/api/auth/register').send({ ...account, username: 'squatter', email }).expect(201);
    await t.otpFor(email);
    const res = await t.googleSignIn({ ...claims, sub: 'g-4', email });
    assert.equal(res.status, 200);
    await t.login(email).expect(401);
  });
});
