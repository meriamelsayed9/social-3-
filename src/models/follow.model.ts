import { model, Schema } from 'mongoose';

const followSchema = new Schema(
  {
    follower: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    following: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // "pending" is a follow request waiting for a private account to approve it
    status: { type: String, enum: ['pending', 'accepted'], required: true },
  },
  { timestamps: true },
);
followSchema.index({ follower: 1, following: 1 }, { unique: true });
followSchema.index({ following: 1, status: 1 });

export const Follow = model('Follow', followSchema);
