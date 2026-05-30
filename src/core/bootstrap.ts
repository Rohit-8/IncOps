/**
 * Loads .env *before* any other module reads process.env.
 *
 * Must be the very first import in src/server.ts so its side effects run
 * before adapters/state read environment variables at module-init time.
 *
 * Lookup order (first existing file wins):
 *   1. $INCOPS_ENV_FILE (explicit override)
 *   2. $INCOPS_WORKSPACE/.env
 *   3. <cwd>/.env
 *   4. <server-dir>/../.env  (when running compiled dist/server.js)
 */
import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const candidates: Array<string | undefined> = [
  process.env.INCOPS_ENV_FILE,
  process.env.INCOPS_WORKSPACE ? join(process.env.INCOPS_WORKSPACE, '.env') : undefined,
  join(process.cwd(), '.env'),
  resolve(here, '..', '.env'),
  resolve(here, '..', '..', '.env'),
];

for (const path of candidates) {
  if (path && existsSync(path)) {
    loadDotenv({ path });
    break;
  }
}
