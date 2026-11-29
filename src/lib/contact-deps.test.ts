import { describe, expect, it } from 'vitest';
import { contactDeps } from '@/lib/contact-deps';

describe('contactDeps', () => {
  it('opens the book door for ?door=book while booking is published', () => {
    expect(contactDeps({ door: 'book' }, true).door).toBe('book');
    expect(contactDeps({ door: 'book', message: 'hi' }, true).door).toBe(
      'book',
    );
  });

  it('opens the message door otherwise', () => {
    expect(contactDeps({ door: 'book' }, false).door).toBe('message');
    expect(contactDeps({}, true).door).toBe('message');
    expect(contactDeps({ door: 'ai' }, true).door).toBe('message');
    expect(contactDeps({ door: ['book'] }, true).door).toBe('message');
  });

  it('reads a confirm token only on the book door', () => {
    expect(
      contactDeps({ door: 'book', confirm: 'a.b', outcome: 'booked' }, true),
    ).toEqual({ door: 'book', confirm: 'a.b', outcome: 'booked' });
    expect(contactDeps({ door: 'book', confirm: '' }, true).confirm).toBeNull();
    expect(contactDeps({ confirm: 'a.b' }, true)).toEqual({
      door: 'message',
      confirm: null,
      outcome: null,
    });
  });
});
