import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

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
  const standaloneWebDir = path.join(HERE, 'web');
  const isStandalone = fs.existsSync(path.join(standaloneWebDir, 'index.html'));

  const dataDir = path.resolve(
    process.env.DATA_DIR ||
      (isStandalone ? path.resolve(HERE, '..', 'data') : path.join(REPO_ROOT, 'data')),
  );
  fs.mkdirSync(dataDir, { recursive: true });

  const dbPath = path.join(dataDir, 'recall.db');
  const webDistDir = path.resolve(
    process.env.WEB_DIST_DIR ||
      (isStandalone ? standaloneWebDir : path.join(REPO_ROOT, 'apps', 'web', 'dist')),
  );

  return { host, port, dataDir, dbPath, webDistDir };
}
