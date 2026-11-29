import { type Locale, splitLocale } from '@/lib/i18n';
import {
  markdownPath,
  type PageId,
  pageForSlug,
  pagePath,
} from '@/lib/page-registry';

export const SITE_HOST = 'zenetlabs.com';
const PREVIEW_SUFFIX = '.zenetlabs.workers.dev';

export const ALIAS_HOSTS: ReadonlySet<string> = new Set([
  'www.zenetlabs.com',
  'zenettech.com',
  'www.zenettech.com',
  'zenettechnology.com',
  'www.zenettechnology.com',
  'sabatemartinez.com',
  'www.sabatemartinez.com',
]);

const LEGACY_PAGES: ReadonlyMap<string, PageId> = new Map([
  ['/privacy-policy', 'privacy'],
  ['/cookies-policy', 'cookies'],
  ['/about-us', 'about'],
  ['/contact-us', 'contact'],
]);

// The old booking page is the contact page's book door now (`?door=book` is
// added by redirectTarget); its markdown twin is the contact page's.
const BOOK_SLUGS: ReadonlySet<string> = new Set(['/book', '/reservar']);

type Legacy = { path: string; door: boolean };

function bookTarget(locale: Locale, slug: string): Legacy | null {
  if (BOOK_SLUGS.has(slug))
    return { path: pagePath(locale, 'contact'), door: true };
  if (slug.endsWith('.md') && BOOK_SLUGS.has(slug.slice(0, -3)))
    return { path: markdownPath(locale, 'contact'), door: false };
  return null;
}

function collapseLeadingSlashes(pathname: string): string {
  return pathname.replace(/^\/{2,}/, '/');
}

function stripDefaultLocale(pathname: string): string {
  let path = collapseLeadingSlashes(pathname);
  while (path === '/en' || path.startsWith('/en/')) {
    path = collapseLeadingSlashes(path === '/en' ? '/' : path.slice(3));
  }
  return path;
}

function stripTrailingSlash(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.replace(/\/+$/, '') || '/';
  }
  return pathname;
}

function mapLegacyPath(pathname: string): Legacy {
  const path = stripDefaultLocale(pathname);
  const { locale, rest } = splitLocale(path);
  const slug = `/${rest.replace(/^\/+|\/+$/g, '')}`;
  const book = bookTarget(locale, slug);
  if (book) return book;
  const [, first] = slug.split('/');

  const page =
    first === 'blog' ? 'home' : (LEGACY_PAGES.get(slug) ?? pageForSlug(slug));
  return { path: page ? pagePath(locale, page) : path, door: false };
}

export function isLiveHost(hostname: string): boolean {
  return hostname === SITE_HOST;
}

export function isPreviewHost(hostname: string): boolean {
  return hostname.endsWith(PREVIEW_SUFFIX);
}

export function isOwnedHost(hostname: string): boolean {
  return (
    isLiveHost(hostname) ||
    ALIAS_HOSTS.has(hostname) ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    isPreviewHost(hostname)
  );
}

export function redirectTarget(url: URL): string | null {
  if (!isOwnedHost(url.hostname)) return null;
  const hostChange =
    ALIAS_HOSTS.has(url.hostname) ||
    (url.hostname === SITE_HOST && url.protocol === 'http:');
  const legacy = mapLegacyPath(url.pathname);
  const pathname = stripTrailingSlash(legacy.path);
  if (!hostChange && pathname === url.pathname) return null;

  const target = new URL(url);
  if (hostChange) {
    target.protocol = 'https:';
    target.hostname = SITE_HOST;
    target.port = '';
  }
  target.pathname = pathname;
  if (legacy.door) target.searchParams.set('door', 'book');
  return target.href;
}

// A legacy booking link carries an emailed confirm token: only the visitor's
// browser may keep that redirect, never a shared cache.
export function redirectCacheControl(url: URL): string {
  return url.searchParams.has('confirm')
    ? 'private, max-age=3600'
    : 'max-age=3600';
}
