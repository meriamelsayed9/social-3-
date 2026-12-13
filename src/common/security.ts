import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import { env } from '../config/env.js';

const BCRYPT_ROUNDS = 12;
// Compared against when no user exists, so response time does not reveal accounts
const dummyHash = bcrypt.hashSync('dummy-password', BCRYPT_ROUNDS);

export const hashPassword = (plain: string) => bcrypt.hash(plain, BCRYPT_ROUNDS);
export const verifyPassword = (plain: string, hash?: string | null) =>
  bcrypt.compare(plain, hash ?? dummyHash).then((ok) => ok && Boolean(hash));

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export const generateOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const hashOtp = (code: string) =>
  createHmac('sha256', env.OTP_SECRET).update(code).digest('hex');
export const safeEqual = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
