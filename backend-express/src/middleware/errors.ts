import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ZodError) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: error.issues } });
    return;
  }
  if (error && typeof error.status === 'number' && error.status >= 400 && error.status < 500) {
    res.status(error.status).json({ error: { code: error.status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', message: error.message } });
    return;
  }
  console.error('Unhandled request error', error);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
};
