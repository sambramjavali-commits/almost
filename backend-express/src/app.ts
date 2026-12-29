import crypto from 'node:crypto';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { env } from './config.js';
import { errorHandler } from './middleware/errors.js';
import api from './routes/api.js';
import type { AuthenticatedRequest } from './types.js';

export const app = express();
app.disable('x-powered-by');
app.use(helmet());

const allowedOrigins = new Set([
  env.FRONTEND_ORIGIN,
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.has(origin)) {
        cb(null, true);
        return;
      }
      cb(new Error('Origin not allowed by CORS'));
    },
    credentials: false,
  })
);
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  const requestId = crypto.randomUUID();
  (req as AuthenticatedRequest).requestId = requestId;
  res.setHeader('x-request-id', requestId);
  next();
});
app.use(
  '/api',
  rateLimit({
    windowMs: 60_000,
    limit: 240,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  })
);
app.get('/health', (_req, res) =>
  res.json({
    data: {
      status: 'ok',
      backend: 'express-supabase',
      supabaseUrl: env.SUPABASE_URL,
      buckets: [env.BUCKET_PHOTOS, env.BUCKET_VIDEOS, env.BUCKET_DOCUMENTS],
    },
  })
);
app.use('/api', api);
app.use((_req, res) =>
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } })
);
app.use(errorHandler);
