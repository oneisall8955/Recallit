import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  webDistDir: string;
}

export function loadConfig(): AppConfig {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3456);
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(REPO_ROOT, 'data'));
  fs.mkdirSync(dataDir, { recursive: true });

  const dbPath = path.join(dataDir, 'recall.db');
  const webDistDir = path.resolve(
    process.env.WEB_DIST_DIR || path.join(REPO_ROOT, 'apps', 'web', 'dist'),
  );

  return { host, port, dataDir, dbPath, webDistDir };
}
