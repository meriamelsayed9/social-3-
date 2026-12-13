import { Types } from 'mongoose';
import { AppError } from '../../common/errors.js';
import { Follow } from '../../models/follow.model.js';
import { User, type UserDoc } from '../../models/user.model.js';

const card = (u: UserDoc) => ({
  id: String(u._id),
  username: u.username,
  fullName: u.fullName,
  isPrivate: u.isPrivate,
});

const settingsOf = (u: UserDoc) => ({
  isPrivate: u.isPrivate,
  showEmail: u.showEmail,
  showInSuggestions: u.showInSuggestions,
});

async function counts(userId: Types.ObjectId) {
  const [followersCount, followingCount] = await Promise.all([
    Follow.countDocuments({ following: userId, status: 'accepted' }),
    Follow.countDocuments({ follower: userId, status: 'accepted' }),
  ]);
  return { followersCount, followingCount };
}

async function findVisibleUser(id: string) {
  const user = await User.findOne({ _id: id, emailVerified: true });
  if (!user) throw new AppError(404, 'User not found');
  return user;
}

export async function getOwnProfile(userId: string) {
  const user = await findVisibleUser(userId);
  return {
    ...card(user),
    email: user.email,
    bio: user.bio,
    ...(await counts(user._id)),
  };
}

export async function getProfile(viewerId: string, targetId: string) {
  if (viewerId === targetId) return getOwnProfile(viewerId);
  const user = await findVisibleUser(targetId);
  const follow = await Follow.findOne({ follower: viewerId, following: targetId });
  const followStatus = follow?.status ?? 'none';

  // private accounts expose details to approved followers only
  if (user.isPrivate && followStatus !== 'accepted') return { ...card(user), followStatus };

  return {
    ...card(user),
    followStatus,
    bio: user.bio,
    ...(user.showEmail && { email: user.email }),
    ...(await counts(user._id)),
  };
}

export async function updateProfile(
  userId: string,
  changes: { username?: string; fullName?: string; bio?: string },
) {
  if (changes.username && (await User.exists({ username: changes.username, _id: { $ne: userId } }))) {
    throw new AppError(409, 'Username is already taken');
  }
  await User.updateOne({ _id: userId }, changes);
  return getOwnProfile(userId);
}

export async function getSettings(userId: string) {
  return settingsOf(await findVisibleUser(userId));
}

export async function updateSettings(
  userId: string,
  changes: { isPrivate?: boolean; showEmail?: boolean; showInSuggestions?: boolean },
) {
  await User.updateOne({ _id: userId }, changes);
  // going public approves everyone who was waiting
  if (changes.isPrivate === false) {
    await Follow.updateMany({ following: userId, status: 'pending' }, { status: 'accepted' });
  }
  return getSettings(userId);
}

export async function follow(followerId: string, targetId: string) {
  if (followerId === targetId) throw new AppError(400, 'You cannot follow yourself');
  const target = await findVisibleUser(targetId);
  if (await Follow.exists({ follower: followerId, following: targetId })) {
    throw new AppError(409, 'Already following or requested');
  }
  const status = target.isPrivate ? 'pending' : 'accepted';
  const request = await Follow.create({ follower: followerId, following: targetId, status });
  // the account may have gone public after it was read, missing this new request
  if (status === 'pending' && (await User.exists({ _id: targetId, isPrivate: false }))) {
    await request.updateOne({ status: 'accepted' });
    return { followStatus: 'accepted' };
  }
  return { followStatus: status };
}

/** Unfollows, or cancels a pending request. */
export async function unfollow(followerId: string, targetId: string) {
  const { deletedCount } = await Follow.deleteOne({ follower: followerId, following: targetId });
  if (!deletedCount) throw new AppError(404, 'You are not following this user');
}

export async function listFollowRequests(userId: string) {
  const requests = await Follow.find({ following: userId, status: 'pending' })
    .sort({ createdAt: -1 })
    .populate<{ follower: UserDoc }>('follower');
  return requests.map((r) => card(r.follower));
}

export async function acceptRequest(userId: string, followerId: string) {
  const result = await Follow.updateOne(
    { follower: followerId, following: userId, status: 'pending' },
    { status: 'accepted' },
  );
  if (!result.modifiedCount) throw new AppError(404, 'Follow request not found');
}

export async function rejectRequest(userId: string, followerId: string) {
  const result = await Follow.deleteOne({
    follower: followerId,
    following: userId,
    status: 'pending',
  });
  if (!result.deletedCount) throw new AppError(404, 'Follow request not found');
}

export async function search(viewerId: string, q: string, page: number, limit: number) {
  const prefix = new RegExp(`(^|\\s)${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
  const filter = {
    _id: { $ne: viewerId },
    emailVerified: true,
    $or: [{ username: prefix }, { fullName: prefix }],
  };
  const [users, total] = await Promise.all([
    User.find(filter).sort({ username: 1 }).skip((page - 1) * limit).limit(limit),
    User.countDocuments(filter),
  ]);
  return { users: users.map(card), page, limit, total };
}

/** Friends-of-friends ranked by mutual connections, topped up with the newest accounts. */
export async function suggestions(userId: string, limit: number) {
  const mine = await Follow.find({ follower: userId });
  const followingIds = mine.filter((f) => f.status === 'accepted').map((f) => f.following);
  const excluded = [new Types.ObjectId(userId), ...mine.map((f) => f.following)];

  const mutual = await Follow.aggregate<{ _id: Types.ObjectId; count: number }>([
    { $match: { follower: { $in: followingIds }, following: { $nin: excluded }, status: 'accepted' } },
    { $group: { _id: '$following', count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: 100 },
  ]);
  const eligible = { emailVerified: true, showInSuggestions: true };
  const related = await User.find({ ...eligible, _id: { $in: mutual.map((m) => m._id) } });
  const byId = new Map(related.map((u) => [String(u._id), u]));

  const results = mutual
    .flatMap((m) => {
      const user = byId.get(String(m._id));
      return user ? [{ ...card(user), mutualCount: m.count }] : [];
    })
    .slice(0, limit);

  if (results.length < limit) {
    const others = await User.find({
      ...eligible,
      _id: { $nin: [...excluded, ...related.map((u) => u._id)] },
    })
      .sort({ createdAt: -1 })
      .limit(limit - results.length);
    results.push(...others.map((u) => ({ ...card(u), mutualCount: 0 })));
  }
  return results;
}
