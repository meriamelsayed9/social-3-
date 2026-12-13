import express from 'express';
import type { OAuth2Client } from 'google-auth-library';
import helmet from 'helmet';
import { errorHandler } from './common/errors.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { defaultGoogleClient } from './modules/auth/google.routes.js';
import { commentRouter } from './modules/comment/comment.routes.js';
import { postRouter } from './modules/post/post.routes.js';
import { userRouter } from './modules/user/user.routes.js';

export function createApp(options: { googleClient?: OAuth2Client } = {}) {
  const app = express();
  app.use(helmet());
  // large enough for a maximum-length post with every character sent as \uXXXX
  app.use(express.json({ limit: '20kb' }));

  app.use('/api/auth', authRouter(options.googleClient ?? defaultGoogleClient()));
  app.use('/api/users', userRouter());
  app.use('/api/posts', postRouter());
  app.use('/api/comments', commentRouter());

  app.use((_req, res) => {
    res.status(404).json({ message: 'Route not found' });
  });
  app.use(errorHandler);
  return app;
}
