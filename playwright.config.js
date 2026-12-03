import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.PUREMP3_E2E_DATA_DIR ||= mkdtempSync(path.join(tmpdir(), 'puremp3-browser-'));
const data = process.env.PUREMP3_E2E_DATA_DIR;
const port = Number(process.env.PUREMP3_TEST_PORT || 18765);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  globalTeardown: './tests/browser/teardown.js',
  use: { baseURL, browserName: 'chromium', trace: 'retain-on-failure' },
  webServer: {
    command: `${process.env.PYTHON || 'python3'} server.py --host 127.0.0.1 --port ${port}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    env: {
      APP_DATA_DIR: data,
      APP_DB_PATH: path.join(data, 'app.sqlite3'),
      APP_BASE_URL: baseURL,
      APP_CONFIG_PATH: path.resolve('public/config/app-config.json'),
      APP_PUBLIC_DIR: path.resolve('public'),
    },
  },
});
