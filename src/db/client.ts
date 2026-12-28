import { createClient } from '@libsql/client/web';
import { drizzle } from 'drizzle-orm/libsql';
import * as schema from './schema.js';

export type Database = ReturnType<typeof createDb>;

export function createDb(url: string, authToken?: string) {
  const client = createClient({
    url,
    authToken: authToken || undefined,
  });
  return drizzle(client, { schema });
}
