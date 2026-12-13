import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import { simpleParser } from 'mailparser';
import mongoose from 'mongoose';
import { SMTPServer } from 'smtp-server';
import request from 'supertest';

export const PASSWORD = 'Passw0rd123';
const CLIENT_ID = 'test-client.apps.googleusercontent.com';

export async function startContext() {
  // --- real SMTP server that captures mail ---
  const inbox: { to: string; code: string }[] = [];
  const smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    onData(stream, session, done) {
      simpleParser(stream).then((mail) => {
        const code = mail.text?.match(/\d{6}/)?.[0] ?? '';
        inbox.push({ to: session.envelope.rcptTo[0]!.address, code });
        done();
      }, done);
    },
  });
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));

  // --- local stand-in for Google's token and certificate endpoints ---
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const codes = new Map<string, { claims: object; challenge: string }>();
  const google = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/certs') return void res.end(JSON.stringify({ k1: keys.publicKey }));
      const params = new URLSearchParams(body);
      const grant = codes.get(params.get('code') ?? '');
      const challenge = createHash('sha256')
        .update(params.get('code_verifier') ?? '')
        .digest('base64url');
      if (!grant || grant.challenge !== challenge) {
        res.statusCode = 400;
        return void res.end(JSON.stringify({ error: 'invalid_grant' }));
      }
      codes.delete(params.get('code')!);
      const idToken = jwt.sign(grant.claims, keys.privateKey, {
        algorithm: 'RS256',
        keyid: 'k1',
        issuer: 'https://accounts.google.com',
        audience: CLIENT_ID,
        expiresIn: 300,
      });
      res.end(JSON.stringify({ access_token: 'x', id_token: idToken, expires_in: 300 }));
    });
  });
  await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
  const googleUrl = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;

  const uri = process.env.MONGODB_URI_TEST ?? 'mongodb://127.0.0.1:27017/social_app_test';
  if (!new URL(uri).pathname.endsWith('_test')) {
    throw new Error('Test database name must end with _test (it gets dropped)');
  }
  Object.assign(process.env, {
    MONGODB_URI: uri,
    APP_URL: 'http://localhost:3000',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    OTP_SECRET: 'c'.repeat(40),
    OTP_COOLDOWN_SECONDS: '0',
    AUTH_RATE_LIMIT: '10000',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String((smtp.server.address() as AddressInfo).port),
    MAIL_FROM: 'no-reply@example.com',
  });

  // imported after the environment is set
  const { createApp } = await import('../src/app.js');
  const { connectDatabase } = await import('../src/db.js');
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  await connectDatabase(uri);

  const app = createApp({
    googleClient: new OAuth2Client({
      clientId: CLIENT_ID,
      clientSecret: 'test-secret',
      redirectUri: 'http://localhost:3000/api/auth/google/callback',
      endpoints: {
        oauth2TokenUrl: `${googleUrl}/token`,
        oauth2FederatedSignonPemCertsUrl: `${googleUrl}/certs`,
      },
    }),
  });
  const api = request(app);

  /** Waits for the next email to this address and removes it from the inbox. */
  async function otpFor(email: string) {
    for (let i = 0; i < 200; i++) {
      const index = inbox.findIndex((m) => m.to === email);
      if (index >= 0) return inbox.splice(index, 1)[0]!.code;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`No email for ${email}`);
  }

  const login = (email: string, password = PASSWORD) =>
    api.post('/api/auth/login').send({ email, password });

  async function createUser(username: string, fullName = `User ${username}`) {
    const email = `${username}@example.com`;
    await api
      .post('/api/auth/register')
      .send({ username, fullName, email, password: PASSWORD })
      .expect(201);
    await api
      .post('/api/auth/verify-email')
      .send({ email, code: await otpFor(email) })
      .expect(200);
    const { body } = await login(email).expect(200);
    const auth = { Authorization: `Bearer ${body.accessToken}` };
    const me = await api.get('/api/users/me').set(auth).expect(200);
    return { id: me.body.id as string, email, auth, ...(body as { accessToken: string; refreshToken: string }) };
  }

  /** Walks the full redirect flow as a browser would. */
  async function googleSignIn(claims: object) {
    const start = await api.get('/api/auth/google').expect(302);
    const url = new URL(start.headers.location!);
    const code = randomUUID();
    codes.set(code, { claims, challenge: url.searchParams.get('code_challenge')! });
    const cookies = start.headers['set-cookie'] as unknown as string[];
    return api
      .get('/api/auth/google/callback')
      .query({ code, state: url.searchParams.get('state')!, scope: 'openid' })
      .set('Cookie', cookies.map((c) => c.split(';')[0]).join('; '));
  }

  async function close() {
    await mongoose.disconnect();
    await new Promise<void>((r) => smtp.close(r));
    google.close();
  }

  return { api, inbox, otpFor, login, createUser, googleSignIn, close };
}
