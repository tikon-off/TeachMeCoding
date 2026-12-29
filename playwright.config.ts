import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  testIgnore: ['**/teaching.spec.ts', '**/intake.spec.ts', '**/command-approval.spec.ts', '**/web-fetch-approval.spec.ts', '**/mcp-approval.spec.ts'],
  outputDir: 'artifacts/browser',
  use: { channel: 'chrome', locale: 'en-US', viewport: { width: 1100, height: 760 } },
  webServer: [
    { command: 'pnpm exec tsx tests/serve-browser.ts production', url: 'http://127.0.0.1:14320/api/health', reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 } },
    { command: 'pnpm exec tsx tests/serve-browser.ts development', url: 'http://127.0.0.1:14321/api/health', reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 } },
    { command: 'pnpm --filter @remind-me-how-to-code/web dev', url: 'http://127.0.0.1:15173', env: { PORT: '14321', RMHTC_WEB_PORT: '15173' }, reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 } },
  ],
  projects: [
    { name: 'production', use: { baseURL: 'http://127.0.0.1:14320' } },
    { name: 'development', use: { baseURL: 'http://127.0.0.1:15173' } },
  ],
});
