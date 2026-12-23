import { defineConfig } from '@playwright/test';
import { BUILD_OUTPUT } from './e2e/build-output';
import { rejectedConsent } from './e2e/consent-seed';
import {
  ASSISTANT_CHECK_STATE,
  assistantCheckServerConfig,
} from './site.config';

// `pnpm assistant:check`: the question set on the real model, in a local build
// of this checkout (docs/ai-assistant.md "Activation"). Workers inherit the
// variables set here.
process.env.ASSISTANT_CHECK_STARTED ??= String(Date.now());
process.env.ASSISTANT_CHECK_RUN ??= new Date()
  .toISOString()
  .replace(/[:.]/g, '-');
const model = assistantCheckServerConfig({
  chatModel: process.env.CHAT_MODEL,
}).assistant.model;
process.env.ASSISTANT_CHECK_MODEL = model;

const runDir = `assistant-check-reports/${process.env.ASSISTANT_CHECK_RUN}`;
const baseURL = 'http://localhost:4174';
const state = ASSISTANT_CHECK_STATE;

export default defineConfig({
  testDir: './e2e/assistant-check',
  testMatch: '**/*.check.ts',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  outputDir: `${runDir}/playwright`,
  globalTeardown: './e2e/assistant-check/teardown.ts',
  use: {
    browserName: 'chromium',
    baseURL,
    storageState: rejectedConsent(baseURL),
    trace: 'off',
    screenshot: 'off',
  },
  webServer: [
    {
      command: 'node scripts/fake-services.mjs',
      url: 'http://127.0.0.1:4175/__health',
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      // A failed start leaves no build that could reach Workers AI behind.
      command: `${[
        `mkdir -p ${runDir}`,
        `rm -rf ${state}`,
        `pnpm db:migrate:local --persist-to ${state}`,
        `node scripts/local-secrets.mjs --persist-to ${state}`,
        'pnpm build',
        `pnpm exec vite preview --port 4174 --strictPort > ${runDir}/server.log 2>&1`,
      ].join(' && ')} || { rm -rf ${BUILD_OUTPUT} ${state}; exit 1; }`,
      env: { ASSISTANT_CHECK: '1', CHAT_MODEL: model },
      url: baseURL,
      reuseExistingServer: false,
      timeout: 900_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
