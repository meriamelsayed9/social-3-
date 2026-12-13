import type { Types } from 'mongoose';
import { AppError } from '../../common/errors.js';
import { Follow } from '../../models/follow.model.js';
import { Post } from '../../models/post.model.js';
import { User } from '../../models/user.model.js';

/** Same rule as profiles: own content, a public account, or an approved follower. */
export async function canViewContentOf(viewerId: string, ownerId: Types.ObjectId) {
  if (String(ownerId) === viewerId) return true;
  const owner = await User.findOne({ _id: ownerId, emailVerified: true });
  if (!owner) return false;
  if (!owner.isPrivate) return true;
  return Boolean(await Follow.exists({ follower: viewerId, following: ownerId, status: 'accepted' }));
}

/** A hidden post is reported as 404 so that its existence is not revealed. */
export async function findViewablePost(viewerId: string, postId: string) {
  const post = await Post.findById(postId);
  if (!post || !(await canViewContentOf(viewerId, post.owner))) {
    throw new AppError(404, 'Post not found');
  }
  return post;
}
