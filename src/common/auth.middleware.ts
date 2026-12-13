import type { RequestHandler } from 'express';
import { verifyAccessToken } from '../modules/auth/session.service.js';
import { AppError } from './errors.js';

declare global {
  namespace Express {
    interface Request {
      auth?: { userId: string; sessionId: string };
    }
  }
}

export const requireAuth: RequestHandler = async (req, _res, next) => {
  const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
  if (scheme !== 'Bearer' || !token) throw new AppError(401, 'Authentication required');
  req.auth = await verifyAccessToken(token);
  next();
};
