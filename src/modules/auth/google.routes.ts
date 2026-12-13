import cookieParser from 'cookie-parser';
import { Router, type CookieOptions } from 'express';
import { CodeChallengeMethod, OAuth2Client, type TokenPayload } from 'google-auth-library';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../common/errors.js';
import { safeEqual } from '../../common/security.js';
import { env } from '../../config/env.js';
import { loginWithGoogle } from './auth.service.js';

const STATE = 'g_state';
const VERIFIER = 'g_verifier';
const cookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.APP_URL.startsWith('https://'),
  path: '/api/auth/google',
};

export const googleRedirectUri = () => new URL('/api/auth/google/callback', env.APP_URL).href;

export function defaultGoogleClient() {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return undefined;
  return new OAuth2Client({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: googleRedirectUri(),
  });
}

/** OAuth 2.0 authorization code flow with state (CSRF protection) and PKCE. */
export function googleRouter(client?: OAuth2Client) {
  const router = Router();
  router.use(cookieParser());

  const requireClient = () => {
    if (!client) throw new AppError(503, 'Google Sign-In is not configured');
    return client;
  };

  router.get('/', async (_req, res) => {
    const google = requireClient();
    const state = randomBytes(32).toString('hex');
    const { codeVerifier, codeChallenge } = await google.generateCodeVerifierAsync();
    const maxAge = 10 * 60 * 1000;
    res.cookie(STATE, state, { ...cookieOptions, maxAge });
    res.cookie(VERIFIER, codeVerifier, { ...cookieOptions, maxAge });
    res.redirect(
      google.generateAuthUrl({
        scope: ['openid', 'email', 'profile'],
        state,
        code_challenge: codeChallenge!,
        code_challenge_method: CodeChallengeMethod.S256,
      }),
    );
  });

  router.get('/callback', async (req, res) => {
    const google = requireClient();
    // Google adds extra query parameters, so this schema is intentionally not strict
    const { code, state } = z
      .object({ code: z.string().min(1), state: z.string().min(1) })
      .parse(req.query);
    const expected: unknown = req.cookies[STATE];
    const codeVerifier: unknown = req.cookies[VERIFIER];
    res.clearCookie(STATE, cookieOptions);
    res.clearCookie(VERIFIER, cookieOptions);
    if (typeof expected !== 'string' || typeof codeVerifier !== 'string' || !safeEqual(state, expected)) {
      throw new AppError(400, 'Invalid OAuth state');
    }

    let profile: TokenPayload | undefined;
    try {
      const { tokens } = await google.getToken({ code, codeVerifier });
      const ticket = await google.verifyIdToken({
        idToken: tokens.id_token!,
        audience: google._clientId!,
      });
      profile = ticket.getPayload();
    } catch (error) {
      console.error('Google sign-in failed:', (error as Error).message);
    }
    if (!profile) throw new AppError(401, 'Google authentication failed');

    res.set('Cache-Control', 'no-store');
    res.json(await loginWithGoogle(profile, req.headers['user-agent']));
  });

  return router;
}
