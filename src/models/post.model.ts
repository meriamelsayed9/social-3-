import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const postSchema = new Schema(
  {
    content: { type: String, required: true, trim: true, maxlength: 3000 },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  },
  { timestamps: true },
);
postSchema.index({ owner: 1, createdAt: -1 });

export type PostDoc = HydratedDocument<InferSchemaType<typeof postSchema>>;
export const Post = model('Post', postSchema);
