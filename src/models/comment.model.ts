import { model, Schema, type HydratedDocument, type InferSchemaType } from 'mongoose';

const commentSchema = new Schema(
  {
    content: { type: String, required: true, trim: true, maxlength: 1000 },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    post: { type: Schema.Types.ObjectId, ref: 'Post', required: true, immutable: true },
  },
  { timestamps: true },
);
commentSchema.index({ post: 1, createdAt: 1 });

export type CommentDoc = HydratedDocument<InferSchemaType<typeof commentSchema>>;
export const Comment = model('Comment', commentSchema);
