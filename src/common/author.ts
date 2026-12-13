import type { UserDoc } from '../models/user.model.js';

/** The only user fields exposed next to posts and comments. */
export const author = (u: UserDoc) => ({
  id: String(u._id),
  username: u.username,
  fullName: u.fullName,
});
