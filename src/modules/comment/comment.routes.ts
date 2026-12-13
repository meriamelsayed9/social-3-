import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../common/auth.middleware.js';
import * as v from '../../common/validation.js';
import * as comments from './comment.service.js';

export const commentBody = z.strictObject({ content: v.content(1000) });

export function commentRouter() {
  const router = Router();
  router.use(requireAuth);

  router.get('/:commentId', async (req, res) => {
    res.json(await comments.getComment(req.auth!.userId, v.objectId.parse(req.params.commentId)));
  });
  router.patch('/:commentId', async (req, res) => {
    const id = v.objectId.parse(req.params.commentId);
    const { content } = commentBody.parse(req.body);
    res.json(await comments.updateComment(req.auth!.userId, id, content));
  });
  router.delete('/:commentId', async (req, res) => {
    await comments.deleteComment(req.auth!.userId, v.objectId.parse(req.params.commentId));
    res.status(204).end();
  });

  return router;
}
