// Loads server/.env (if present) before config.ts reads process.env. Imported first by index.ts.
// Variables already set in the real environment win over the file.
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.env.ENV_FILE || join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (existsSync(file)) process.loadEnvFile(file);
