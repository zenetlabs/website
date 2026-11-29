import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n';
import {
  bookingHref,
  CTA_TARGET,
  ctaTarget,
  isCurrent,
  NAV,
  navHref,
} from '@/lib/nav';

describe('navHref', () => {
  it.each([
    ['en', ['/services', '/pricing', '/case-studies', '/about']],
    ['es', ['/es/servicios', '/es/precios', '/es/casos', '/es/sobre-nosotros']],
  ] as const)('resolves the header targets in %s', (locale, expected) => {
    expect(NAV.map((item) => navHref(locale, item.target))).toEqual(expected);
  });

  it.each([
    ['en', '/contact?door=book'],
    ['es', '/es/contacto?door=book'],
  ] as const satisfies readonly (readonly [Locale, string])[])(
    'points the CTA in %s at the booking door',
    (locale, expected) => {
      expect(navHref(locale, CTA_TARGET)).toBe(expected);
    },
  );
});

describe('ctaTarget', () => {
  const flags = (published: boolean) => ({
    calculator: { published: false },
    booking: { published },
  });

  it.each([
    ['en', '/contact?door=book'],
    ['es', '/es/contacto?door=book'],
  ] as const satisfies readonly (readonly [Locale, string])[])(
    'sends the CTA in %s to the booking door once it is published',
    (locale, expected) => {
      expect(navHref(locale, ctaTarget(flags(true)))).toBe(expected);
    },
  );

  it('falls back to the contact page while booking is off', () => {
    expect(ctaTarget(flags(false))).toEqual({ page: 'contact' });
  });
});

describe('isCurrent', () => {
  it('marks a page target on its own page', () => {
    expect(isCurrent({ page: 'pricing' }, 'pricing')).toBe(true);
    expect(isCurrent({ page: 'pricing' }, 'about')).toBe(false);
  });

  it('marks the services hub but not a service page', () => {
    expect(isCurrent({ page: 'services' }, 'services')).toBe(true);
    expect(isCurrent({ page: 'services' }, 'automation')).toBe(false);
  });

  it('marks nothing without a current page', () => {
    expect(isCurrent({ page: 'pricing' }, undefined)).toBe(false);
  });

  it('never marks a door, not even on its own page', () => {
    expect(isCurrent({ page: 'contact', door: 'book' }, 'contact')).toBe(false);
    expect(isCurrent({ page: 'contact' }, 'contact')).toBe(true);
  });
});

describe('bookingHref', () => {
  it('opens the book door, with a time picked when given', () => {
    expect(bookingHref('en')).toBe('/contact?door=book');
    expect(bookingHref('es')).toBe('/es/contacto?door=book');
    expect(bookingHref('en', 1794211200000)).toBe(
      '/contact?door=book&slot=1794211200000',
    );
    expect(bookingHref('es', 1794211200000)).toBe(
      '/es/contacto?door=book&slot=1794211200000',
    );
  });
});
