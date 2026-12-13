import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../common/auth.middleware.js';
import * as v from '../../common/validation.js';
import * as users from './user.service.js';

const atLeastOne = (o: object) => Object.keys(o).length > 0;
const limit = z.coerce.number().int().min(1).max(50);

const schemas = {
  profile: z
    .strictObject({
      username: v.username.optional(),
      fullName: v.fullName.optional(),
      bio: z.string().trim().max(160).optional(),
    })
    .refine(atLeastOne, 'Provide at least one field'),
  settings: z
    .strictObject({
      isPrivate: z.boolean().optional(),
      showEmail: z.boolean().optional(),
      showInSuggestions: z.boolean().optional(),
    })
    .refine(atLeastOne, 'Provide at least one setting'),
  search: z.strictObject({
    q: z.string().trim().min(1).max(50),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: limit.default(20),
  }),
  suggestions: z.strictObject({ limit: limit.default(10) }),
};

export function userRouter() {
  const router = Router();
  router.use(requireAuth);

  router.get('/me', async (req, res) => {
    res.json(await users.getOwnProfile(req.auth!.userId));
  });
  router.patch('/me', async (req, res) => {
    res.json(await users.updateProfile(req.auth!.userId, schemas.profile.parse(req.body)));
  });

  router.get('/me/settings', async (req, res) => {
    res.json(await users.getSettings(req.auth!.userId));
  });
  router.patch('/me/settings', async (req, res) => {
    res.json(await users.updateSettings(req.auth!.userId, schemas.settings.parse(req.body)));
  });

  router.get('/me/follow-requests', async (req, res) => {
    res.json({ requests: await users.listFollowRequests(req.auth!.userId) });
  });
  router.post('/me/follow-requests/:id/accept', async (req, res) => {
    await users.acceptRequest(req.auth!.userId, v.objectId.parse(req.params.id));
    res.status(204).end();
  });
  router.delete('/me/follow-requests/:id', async (req, res) => {
    await users.rejectRequest(req.auth!.userId, v.objectId.parse(req.params.id));
    res.status(204).end();
  });

  router.get('/search', async (req, res) => {
    const { q, page, limit } = schemas.search.parse(req.query);
    res.json(await users.search(req.auth!.userId, q, page, limit));
  });
  router.get('/suggestions', async (req, res) => {
    const query = schemas.suggestions.parse(req.query);
    res.json({ users: await users.suggestions(req.auth!.userId, query.limit) });
  });

  router.get('/:id', async (req, res) => {
    res.json(await users.getProfile(req.auth!.userId, v.objectId.parse(req.params.id)));
  });
  router.post('/:id/follow', async (req, res) => {
    res.status(201).json(await users.follow(req.auth!.userId, v.objectId.parse(req.params.id)));
  });
  router.delete('/:id/follow', async (req, res) => {
    await users.unfollow(req.auth!.userId, v.objectId.parse(req.params.id));
    res.status(204).end();
  });

  return router;
}
