import nodemailer from 'nodemailer';
import { env } from '../config/env.js';

const transport = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: env.SMTP_SECURE,
  // never send SMTP credentials over an unencrypted connection
  requireTLS: Boolean(env.SMTP_USER) && !env.SMTP_SECURE,
  ...(env.SMTP_USER && { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } }),
});

export const sendMail = (to: string, subject: string, text: string) =>
  transport.sendMail({ from: env.MAIL_FROM, to, subject, text });
