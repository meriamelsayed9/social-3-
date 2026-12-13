import { randomUUID } from 'node:crypto';
import { model, Schema, Types, type InferSchemaType } from 'mongoose';
import { User } from './user.model.js';

export const NOTIFICATION_TYPES = ['follow', 'follow_request', 'follow_accepted', 'comment'] as const;

const userReference = {
  type: Schema.Types.ObjectId,
  ref: 'User',
  required: true,
  immutable: true,
  validate: {
    validator: async (id: Types.ObjectId) => Boolean(await User.exists({ _id: id })),
    message: '{PATH} does not match an existing user',
  },
} as const;

const notificationSchema = new Schema(
  {
    notification_id: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      default: () => randomUUID(),
    },
    recipient_id: userReference,
    sender_id: userReference,
    type: { type: String, enum: NOTIFICATION_TYPES, required: true, immutable: true },
    // a post, comment or user depending on the type, so it has no single "ref"
    target_id: { type: Schema.Types.ObjectId, required: true, immutable: true },
    is_read: { type: Boolean, default: false, required: true },
  },
  {
    timestamps: { createdAt: 'created_at' as const, updatedAt: false as const },
    strict: 'throw', // unknown fields are an error rather than silently dropped
  },
);

notificationSchema.pre('validate', function () {
  if (this.recipient_id && this.sender_id && String(this.recipient_id) === String(this.sender_id)) {
    this.invalidate('sender_id', 'Users cannot be notified about their own actions');
  }
});

// a user's notifications, newest first, optionally only unread ones
notificationSchema.index({ recipient_id: 1, created_at: -1 });
notificationSchema.index({ recipient_id: 1, is_read: 1, created_at: -1 });
// the same event is stored once
notificationSchema.index({ recipient_id: 1, sender_id: 1, type: 1, target_id: 1 }, { unique: true });

export type NotificationRecord = InferSchemaType<typeof notificationSchema>;
export const Notification = model('Notification', notificationSchema);
