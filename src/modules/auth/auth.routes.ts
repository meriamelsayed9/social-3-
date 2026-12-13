import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { requireAuth } from '../../common/auth.middleware.js';
import { AppError } from '../../common/errors.js';
import * as v from '../../common/validation.js';
import { env } from '../../config/env.js';
import * as auth from './auth.service.js';
import { googleRouter } from './google.routes.js';
import * as sessions from './session.service.js';

const code = z.string().regex(/^\d{6}$/, 'Code must be 6 digits');
const schemas = {
  register: z.strictObject({
    username: v.username,
    fullName: v.fullName,
    email: v.email,
    password: v.password,
  }),
  verify: z.strictObject({ email: v.email, code }),
  email: z.strictObject({ email: v.email }),
  login: z.strictObject({ email: v.email, password: z.string().min(1).max(200) }),
  refresh: z.strictObject({ refreshToken: z.string().min(1) }),
  reset: z.strictObject({ email: v.email, code, newPassword: v.password }),
};

/** Not awaited, so response time does not reveal whether the account exists. */
const inBackground = (task: Promise<unknown>) =>
  void task.catch((error) => console.error('Email task failed:', error));

export function authRouter(googleClient?: OAuth2Client) {
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: env.AUTH_RATE_LIMIT,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { message: 'Too many requests, try again later' },
    }),
  );
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/register', async (req, res) => {
    const { emailSent } = await auth.register(schemas.register.parse(req.body));
    res.status(201).json({
      message: emailSent
        ? 'Account created. Check your email for the verification code.'
        : 'Account created, but the email failed. Request a new code.',
    });
  });

  router.post('/verify-email', async (req, res) => {
    const body = schemas.verify.parse(req.body);
    await auth.verifyEmail(body.email, body.code);
    res.json({ message: 'Email verified' });
  });

  router.post('/resend-verification', (req, res) => {
    inBackground(auth.resendVerification(schemas.email.parse(req.body).email));
    res.json({ message: 'If the account needs verification, a code has been sent' });
  });

  router.post('/login', async (req, res) => {
    const body = schemas.login.parse(req.body);
    res.json(await auth.login(body.email, body.password, req.headers['user-agent']));
  });

  router.post('/refresh', async (req, res) => {
    res.json(await sessions.rotateSession(schemas.refresh.parse(req.body).refreshToken));
  });

  router.post('/forgot-password', (req, res) => {
    inBackground(auth.forgotPassword(schemas.email.parse(req.body).email));
    res.json({ message: 'If the account exists, a reset code has been sent' });
  });

  router.post('/reset-password', async (req, res) => {
    const body = schemas.reset.parse(req.body);
    await auth.resetPassword(body.email, body.code, body.newPassword);
    res.json({ message: 'Password updated. Please log in again.' });
  });

  router.post('/logout', requireAuth, async (req, res) => {
    await sessions.revokeSession(req.auth!.userId, req.auth!.sessionId);
    res.status(204).end();
  });

  router.post('/logout-all', requireAuth, async (req, res) => {
    await sessions.revokeAllSessions(req.auth!.userId);
    res.status(204).end();
  });

  router.get('/sessions', requireAuth, async (req, res) => {
    res.json({ sessions: await sessions.listSessions(req.auth!.userId, req.auth!.sessionId) });
  });

  router.delete('/sessions/:id', requireAuth, async (req, res) => {
    const id = v.objectId.parse(req.params.id);
    if (!(await sessions.revokeSession(req.auth!.userId, id))) {
      throw new AppError(404, 'Session not found');
    }
    res.status(204).end();
  });

  router.use('/google', googleRouter(googleClient));
  return router;
}
