import { z } from 'zod';

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a number')
  // bcrypt silently ignores everything after 72 bytes
  .refine((v) => Buffer.byteLength(v) <= 72, 'Password is too long');
export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,30}$/, 'Use 3-30 letters, numbers or underscores');
export const fullName = z.string().trim().min(2).max(60);
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const content = (max: number) => z.string().trim().min(1, 'Content is required').max(max);
export const pagination = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
