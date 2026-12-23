import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { siteConfig } from '../../site.config';

// src/lib/site.ts reads the build-time constant at import, and Playwright has
// no `define`: set it first, then import what reaches that module.
Object.assign(globalThis, { __SITE__: siteConfig(undefined) });

// The app's JSON imports carry no import attribute (Vite needs none), Node does.
registerHooks({
  load: (url, context, nextLoad) =>
    nextLoad(
      url,
      url.endsWith('.json')
        ? { ...context, importAttributes: { type: 'json' } }
        : context,
    ),
});

export const loadChecks = () => import('./checks');
export const loadReport = () => import('./report');

export const runDir = () =>
  join('assistant-check-reports', process.env.ASSISTANT_CHECK_RUN ?? 'manual');
