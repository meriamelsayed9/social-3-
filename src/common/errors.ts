import type { ErrorRequestHandler } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';

export class AppError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof z.ZodError) {
    const details = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    res.status(400).json({ message: 'Validation failed', details });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  // the document was deleted between being loaded and saved
  if (err instanceof mongoose.Error.DocumentNotFoundError) {
    res.status(404).json({ message: 'Resource not found' });
    return;
  }
  if (err?.code === 11000) {
    res.status(409).json({ message: 'Resource already exists' });
    return;
  }
  // body-parser errors (malformed JSON, payload too large)
  if (err?.expose && err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ message: 'Invalid request body' });
    return;
  }
  console.error(err);
  res.status(500).json({ message: 'Internal server error' });
};
