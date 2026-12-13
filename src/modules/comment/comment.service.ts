import { author } from '../../common/author.js';
import { AppError } from '../../common/errors.js';
import { Comment, type CommentDoc } from '../../models/comment.model.js';
import { Post } from '../../models/post.model.js';
import type { UserDoc } from '../../models/user.model.js';
import { canViewContentOf, findViewablePost } from '../post/post.access.js';

type Populated = Pick<CommentDoc, '_id' | 'content' | 'createdAt' | 'updatedAt' | 'post'> & { owner: UserDoc };

const view = (comment: Populated) => ({
  id: String(comment._id),
  content: comment.content,
  postId: String(comment.post),
  owner: author(comment.owner),
  createdAt: comment.createdAt,
  updatedAt: comment.updatedAt,
});

const format = async (comment: CommentDoc) =>
  view(await comment.populate<{ owner: UserDoc }>('owner'));

const notFound = () => new AppError(404, 'Comment not found');

/** Loads a comment with its post and works out what this user may do with it. */
async function findComment(userId: string, commentId: string) {
  const comment = await Comment.findById(commentId);
  const post = comment && (await Post.findById(comment.post));
  if (!comment || !post) throw notFound();
  return {
    comment,
    isCommentOwner: String(comment.owner) === userId,
    isPostOwner: String(post.owner) === userId,
    canView: await canViewContentOf(userId, post.owner),
  };
}

export async function createComment(userId: string, postId: string, content: string) {
  const post = await findViewablePost(userId, postId);
  const comment = await Comment.create({ content, owner: userId, post: post._id });
  // the post may have been deleted while the comment was being written
  if (!(await Post.exists({ _id: post._id }))) {
    await comment.deleteOne();
    throw new AppError(404, 'Post not found');
  }
  return format(comment);
}

export async function listComments(userId: string, postId: string, page: number, limit: number) {
  const post = await findViewablePost(userId, postId);
  const [comments, total] = await Promise.all([
    Comment.find({ post: post._id })
      .sort({ createdAt: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate<{ owner: UserDoc }>('owner'),
    Comment.countDocuments({ post: post._id }),
  ]);
  return { comments: comments.map(view), page, limit, total };
}

export async function getComment(userId: string, commentId: string) {
  const { comment, canView } = await findComment(userId, commentId);
  if (!canView) throw notFound();
  return format(comment);
}

export async function updateComment(userId: string, commentId: string, content: string) {
  const { comment, isCommentOwner, canView } = await findComment(userId, commentId);
  if (!canView) throw notFound();
  if (!isCommentOwner) throw new AppError(403, 'Only the comment owner can do this');
  comment.content = content;
  await comment.save();
  return format(comment);
}

/** Owners may delete even after losing access to a private post. */
export async function deleteComment(userId: string, commentId: string) {
  const { comment, isCommentOwner, isPostOwner, canView } = await findComment(userId, commentId);
  if (!isCommentOwner && !isPostOwner) {
    if (!canView) throw notFound();
    throw new AppError(403, 'Only the comment owner or post owner can do this');
  }
  await comment.deleteOne();
}
