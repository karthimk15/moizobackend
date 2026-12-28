import type { AuthUser } from '../shared/index.js';
import type { Database } from '../db/client.js';

export interface Env {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN?: string;
  ADMIN_EMAIL: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  FRONTEND_URL?: string;
  SESSION_SECRET: string;
  OTP_SECRET: string;
  ENVIRONMENT?: string;
}

export interface AppVariables {
  db: Database;
  user: AuthUser | null;
  sessionId: string | null;
}

export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}
