import { model, Schema } from 'mongoose';

export const OTP_PURPOSES = ['verify-email', 'reset-password'] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];

const otpSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  purpose: { type: String, enum: OTP_PURPOSES, required: true },
  codeHash: { type: String, required: true },
  attempts: { type: Number, default: 0 },
  sentAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});
otpSchema.index({ user: 1, purpose: 1 }, { unique: true });

export const Otp = model('Otp', otpSchema);
