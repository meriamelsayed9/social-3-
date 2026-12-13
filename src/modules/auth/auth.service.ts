import { randomBytes } from 'node:crypto';
import type { TokenPayload } from 'google-auth-library';
import { AppError } from '../../common/errors.js';
import { hashPassword, verifyPassword } from '../../common/security.js';
import { Otp } from '../../models/otp.model.js';
import { User } from '../../models/user.model.js';
import { consumeOtp, sendOtp } from './otp.service.js';
import { createSession, revokeAllSessions } from './session.service.js';

interface RegisterInput {
  username: string;
  fullName: string;
  email: string;
  password: string;
}

export async function register({ password, ...data }: RegisterInput) {
  if (await User.exists({ $or: [{ email: data.email }, { username: data.username }] })) {
    throw new AppError(409, 'Email or username is already in use');
  }
  const user = await User.create({ ...data, passwordHash: await hashPassword(password) });
  try {
    await sendOtp(String(user._id), user.email, 'verify-email');
  } catch (error) {
    console.error('Verification email failed:', error);
    return { emailSent: false };
  }
  return { emailSent: true };
}

export async function verifyEmail(email: string, code: string) {
  const user = await User.findOne({ email });
  if (!user) throw new AppError(400, 'Invalid or expired code');
  await consumeOtp(String(user._id), 'verify-email', code);
  user.emailVerified = true;
  await user.save();
}

// The two functions below return silently for unknown emails to prevent account enumeration
export async function resendVerification(email: string) {
  const user = await User.findOne({ email, emailVerified: false });
  if (user) await sendOtp(String(user._id), user.email, 'verify-email');
}

export async function forgotPassword(email: string) {
  const user = await User.findOne({ email });
  if (user) await sendOtp(String(user._id), user.email, 'reset-password');
}

export async function resetPassword(email: string, code: string, newPassword: string) {
  const user = await User.findOne({ email });
  if (!user) throw new AppError(400, 'Invalid or expired code');
  await consumeOtp(String(user._id), 'reset-password', code);
  user.passwordHash = await hashPassword(newPassword);
  user.emailVerified = true; // receiving the code proves ownership of the address
  await user.save();
  await Otp.deleteMany({ user: user._id });
  await revokeAllSessions(String(user._id));
}

export async function login(email: string, password: string, userAgent?: string) {
  const user = await User.findOne({ email }).select('+passwordHash');
  if (!(await verifyPassword(password, user?.passwordHash)) || !user) {
    throw new AppError(401, 'Invalid email or password');
  }
  if (!user.emailVerified) throw new AppError(403, 'Email is not verified');
  return createSession(String(user._id), userAgent);
}

export async function loginWithGoogle(profile: TokenPayload, userAgent?: string) {
  const { sub, email, email_verified, name } = profile;
  if (!email || !email_verified) throw new AppError(401, 'Google email is not verified');
  const normalized = email.toLowerCase();

  let user = await User.findOne({ googleId: sub });
  if (!user) {
    user = await User.findOne({ email: normalized });
    if (user?.googleId) throw new AppError(409, 'Email is linked to another Google account');

    if (user) {
      user.googleId = sub;
      if (!user.emailVerified) {
        // whoever registered never proved ownership, so their password must not survive
        user.set('passwordHash', undefined);
        user.emailVerified = true;
        await Otp.deleteMany({ user: user._id });
        await revokeAllSessions(String(user._id));
      }
      await user.save();
    } else {
      const base = normalized.split('@')[0]!.replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'user';
      user = await User.create({
        googleId: sub,
        email: normalized,
        emailVerified: true,
        fullName: (name?.trim() || base).slice(0, 60),
        username: `${base}_${randomBytes(4).toString('hex')}`,
      });
    }
  }
  return createSession(String(user._id), userAgent);
}
