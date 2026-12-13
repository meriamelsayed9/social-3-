import { createApp } from './app.js';
import { env } from './config/env.js';
import { connectDatabase } from './db.js';

const app = createApp();
await connectDatabase(env.MONGODB_URI);
app.listen(env.PORT, (error) => {
  if (error) throw error;
  console.log(`Social App listening on port ${env.PORT}`);
});
