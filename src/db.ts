import mongoose from 'mongoose';
import './models/notification.model.js';

export async function connectDatabase(uri: string) {
  await mongoose.connect(uri);
  // unique and TTL indexes must exist before requests are served
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}
