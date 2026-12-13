import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { AppError } from '../../common/errors.js';
import { sha256 } from '../../common/security.js';
import { env } from '../../config/env.js';
import { Session } from '../../models/session.model.js';

const ISSUER = 'social-app';

interface Claims {
  sub: string;
  sid: string;
}

const active = () => ({ revokedAt: null, expiresAt: { $gt: new Date() } });

function sign(claims: Claims, secret: string, expiresIn: number) {
  return jwt.sign(claims, secret, {
    algorithm: 'HS256',
    issuer: ISSUER,
    expiresIn,
    jwtid: randomUUID(),
  });
}

function verify(token: string, secret: string): Claims {
  try {
    return jwt.verify(token, secret, { algorithms: ['HS256'], issuer: ISSUER }) as unknown as Claims;
  } catch {
    throw new AppError(401, 'Invalid or expired token');
  }
}

function tokenPair(claims: Claims, refreshTtl: number) {
  return {
    accessToken: sign(claims, env.JWT_ACCESS_SECRET, env.ACCESS_TOKEN_TTL_SECONDS),
    refreshToken: sign(claims, env.JWT_REFRESH_SECRET, refreshTtl),
  };
}

export async function createSession(userId: string, userAgent = '') {
  const _id = new Types.ObjectId();
  const tokens = tokenPair({ sub: userId, sid: String(_id) }, env.REFRESH_TOKEN_TTL_SECONDS);
  await Session.create({
    _id,
    user: userId,
    userAgent: userAgent.slice(0, 200),
    refreshTokenHash: sha256(tokens.refreshToken),
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000),
  });
  return tokens;
}

/** The session is checked on every request, so revocation takes effect immediately. */
export async function verifyAccessToken(token: string) {
  const { sub, sid } = verify(token, env.JWT_ACCESS_SECRET);
  if (!(await Session.exists({ _id: sid, user: sub, ...active() }))) {
    throw new AppError(401, 'Session expired or revoked');
  }
  return { userId: sub, sessionId: sid };
}

/** Rotates the refresh token. Re-using an old one revokes the whole session. */
export async function rotateSession(refreshToken: string) {
  const { sub, sid } = verify(refreshToken, env.JWT_REFRESH_SECRET);
  const session = await Session.findOne({ _id: sid, user: sub, ...active() });
  if (!session) throw new AppError(401, 'Session expired or revoked');

  // the session keeps its original expiry; rotation does not extend it
  const remaining = Math.max(1, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));
  const tokens = tokenPair({ sub, sid }, remaining);
  const rotated = await Session.updateOne(
    { _id: sid, refreshTokenHash: sha256(refreshToken), ...active() },
    { refreshTokenHash: sha256(tokens.refreshToken) },
  );
  if (rotated.modifiedCount !== 1) {
    await revokeSession(sub, sid);
    throw new AppError(401, 'Refresh token reuse detected; session revoked');
  }
  return tokens;
}

export async function revokeSession(userId: string, sessionId: string) {
  const result = await Session.updateOne(
    { _id: sessionId, user: userId, revokedAt: null },
    { revokedAt: new Date() },
  );
  return result.modifiedCount === 1;
}

export async function revokeAllSessions(userId: string) {
  await Session.updateMany({ user: userId, revokedAt: null }, { revokedAt: new Date() });
}

export async function listSessions(userId: string, currentId: string) {
  const sessions = await Session.find({ user: userId, ...active() }).sort({ createdAt: -1 });
  return sessions.map((s) => ({
    id: String(s._id),
    userAgent: s.userAgent,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    current: String(s._id) === currentId,
  }));
}
