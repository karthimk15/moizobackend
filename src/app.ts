import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from './types/env.js';
import { createDb, type Database } from './db/client.js';
import { attachSession } from './middleware/auth.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { categoryRoutes } from './routes/categories.js';
import { eventRoutes } from './routes/events.js';
import { counterRoutes } from './routes/counters.js';
import { entryRoutes } from './routes/entries.js';
import { suggestionRoutes } from './routes/suggestions.js';
import { reportRoutes } from './routes/reports.js';

export function createApp(overrideDb?: Database) {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    const allowedOrigin = (c.env?.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
    const corsMiddleware = cors({
      origin: (origin) => {
        if (!origin) return allowedOrigin;
        if (origin === allowedOrigin) return origin;
        if (origin === 'https://moizofrontend.pages.dev' || origin.endsWith('.moizofrontend.pages.dev')) {
          return origin;
        }
        if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
          return origin;
        }
        return allowedOrigin;
      },
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    });
    return corsMiddleware(c, next);
  });

  app.use('*', async (c, next) => {
    if (overrideDb) {
      c.set('db', overrideDb);
    } else {
      const url = c.env.TURSO_DATABASE_URL;
      if (!url) {
        return c.json({ error: 'TURSO_DATABASE_URL is not configured' }, 500);
      }
      c.set('db', createDb(url, c.env.TURSO_AUTH_TOKEN));
    }
    return next();
  });

  app.use('*', attachSession);

  const api = new Hono<AppEnv>();

  api.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));
  api.route('/auth', authRoutes);
  api.route('/users', userRoutes);
  api.route('/categories', categoryRoutes);
  api.route('/events', eventRoutes);
  api.route('/', counterRoutes);
  api.route('/', entryRoutes);
  api.route('/', suggestionRoutes);
  api.route('/', reportRoutes);

  app.route('/api/v1', api);

  app.onError((err, c) => {
    console.error('Unhandled API error:', err);
    return c.json({ error: 'Internal server error' }, 500);
  });

  return app;
}
