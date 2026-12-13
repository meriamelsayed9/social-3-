import { AppError } from '../../common/errors.js';
import { sendMail } from '../../common/mailer.js';
import { generateOtp, hashOtp, safeEqual } from '../../common/security.js';
import { env } from '../../config/env.js';
import { Otp, type OtpPurpose } from '../../models/otp.model.js';

const MAX_ATTEMPTS = 5;
const SUBJECTS: Record<OtpPurpose, string> = {
  'verify-email': 'Verify your email',
  'reset-password': 'Reset your password',
};

export async function sendOtp(userId: string, to: string, purpose: OtpPurpose) {
  const cooldownStart = new Date(Date.now() - env.OTP_COOLDOWN_SECONDS * 1000);
  if (await Otp.exists({ user: userId, purpose, sentAt: { $gt: cooldownStart } })) return;

  const code = generateOtp();
  await Otp.findOneAndUpdate(
    { user: userId, purpose },
    {
      codeHash: hashOtp(code),
      attempts: 0,
      sentAt: new Date(),
      expiresAt: new Date(Date.now() + env.OTP_TTL_SECONDS * 1000),
    },
    { upsert: true },
  );
  try {
    const minutes = Math.ceil(env.OTP_TTL_SECONDS / 60);
    await sendMail(to, SUBJECTS[purpose], `Your code is ${code}. It expires in ${minutes} minutes.`);
  } catch (error) {
    await Otp.deleteOne({ user: userId, purpose }); // allow an immediate retry
    throw error;
  }
}

/** Single use, expiring, and limited to MAX_ATTEMPTS guesses. */
export async function consumeOtp(userId: string, purpose: OtpPurpose, code: string) {
  const otp = await Otp.findOneAndUpdate(
    { user: userId, purpose, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
  );
  if (otp && safeEqual(otp.codeHash, hashOtp(code))) {
    const { deletedCount } = await Otp.deleteOne({ _id: otp._id, codeHash: otp.codeHash });
    if (deletedCount === 1) return;
  }
  throw new AppError(400, 'Invalid or expired code');
}
