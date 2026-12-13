import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../common/auth.middleware.js';
import * as v from '../../common/validation.js';
import { commentBody } from '../comment/comment.routes.js';
import * as comments from '../comment/comment.service.js';
import * as posts from './post.service.js';

// strict schemas reject client-supplied owner, post or id fields
const postBody = z.strictObject({ content: v.content(3000) });

export function postRouter() {
  const router = Router();
  router.use(requireAuth);

  router.post('/', async (req, res) => {
    const { content } = postBody.parse(req.body);
    res.status(201).json(await posts.createPost(req.auth!.userId, content));
  });
  router.get('/', async (req, res) => {
    const { page, limit } = v.pagination.parse(req.query);
    res.json(await posts.listOwnPosts(req.auth!.userId, page, limit));
  });
  router.get('/:postId', async (req, res) => {
    res.json(await posts.getPost(req.auth!.userId, v.objectId.parse(req.params.postId)));
  });
  router.patch('/:postId', async (req, res) => {
    const id = v.objectId.parse(req.params.postId);
    const { content } = postBody.parse(req.body);
    res.json(await posts.updatePost(req.auth!.userId, id, content));
  });
  router.delete('/:postId', async (req, res) => {
    await posts.deletePost(req.auth!.userId, v.objectId.parse(req.params.postId));
    res.status(204).end();
  });

  router.post('/:postId/comments', async (req, res) => {
    const id = v.objectId.parse(req.params.postId);
    const { content } = commentBody.parse(req.body);
    res.status(201).json(await comments.createComment(req.auth!.userId, id, content));
  });
  router.get('/:postId/comments', async (req, res) => {
    const id = v.objectId.parse(req.params.postId);
    const { page, limit } = v.pagination.parse(req.query);
    res.json(await comments.listComments(req.auth!.userId, id, page, limit));
  });

  return router;
}
