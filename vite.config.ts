import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { expandPreloads } from './scripts/expand-preloads.ts';
import {
  ASSISTANT_CHECK_STATE,
  assistantCheckServerConfig,
  serverConfig,
  siteConfig,
} from './site.config.ts';

const assistantCheck = process.env.ASSISTANT_CHECK === '1';
if (assistantCheck && process.env.CLOUDFLARE_ENV) {
  throw new Error(
    'ASSISTANT_CHECK builds are local only: unset CLOUDFLARE_ENV',
  );
}

const chatModel = process.env.CHAT_MODEL;
const server = assistantCheck
  ? assistantCheckServerConfig({ chatModel })
  : serverConfig(process.env.CLOUDFLARE_ENV, { chatModel });

export default defineConfig({
  resolve: { tsconfigPaths: true },
  define: {
    __SITE__: JSON.stringify(siteConfig(process.env.CLOUDFLARE_ENV)),
    __GA4_ID__: JSON.stringify(siteConfig(process.env.CLOUDFLARE_ENV).ga4Id),
    __SERVER__: JSON.stringify(server),
    __ASSISTANT__: JSON.stringify(
      siteConfig(process.env.CLOUDFLARE_ENV).assistant.published,
    ),
    __WEBMCP__: JSON.stringify(
      siteConfig(process.env.CLOUDFLARE_ENV).webmcp.published,
    ),
    __VOICE__: JSON.stringify(
      siteConfig(process.env.CLOUDFLARE_ENV).voice.published,
    ),
    __CALCULATOR__: JSON.stringify(
      siteConfig(process.env.CLOUDFLARE_ENV).calculator.published,
    ),
    __VOICE_FAKE__: JSON.stringify(
      siteConfig(process.env.CLOUDFLARE_ENV).voice.fakeSdk,
    ),
    __CHAT_FAKE__: JSON.stringify(server.assistant.model === 'fake'),
  },
  build: { modulePreload: false },
  plugins: [
    tailwindcss(),
    cloudflare({
      viteEnvironment: { name: 'ssr' },
      // Workers AI has no local simulator, so only the check gets the binding.
      ...(assistantCheck
        ? {
            config: { ai: { binding: 'AI', remote: true } },
            persistState: { path: ASSISTANT_CHECK_STATE },
          }
        : {}),
    }),
    tanstackStart({ router: { routeFileIgnorePattern: '\\.test\\.' } }),
    react(),
    expandPreloads(),
  ],
});
