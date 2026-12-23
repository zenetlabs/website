import { describe, expect, it } from 'vitest';
import { ALIAS_HOSTS, SITE_HOST } from '@/lib/redirects';
import { workerFor } from '../../cloudflare.config';

describe('cloudflare.config.ts production domains', () => {
  it('are exactly the site host and its aliases, as custom domains', () => {
    const worker = workerFor('production');
    expect(worker).toHaveProperty(
      'domains',
      expect.toSatisfy(
        (domains) =>
          Array.isArray(domains) &&
          domains.toSorted().join() ===
            [SITE_HOST, ...ALIAS_HOSTS].toSorted().join(),
      ),
    );
  });
});
