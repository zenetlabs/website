import { describe, expect, it, vi } from 'vitest';
import {
  contactDoorAsk,
  keepFocus,
  openDoorOrUrl,
  showContactDoor,
  showContactForm,
  subscribeContactDoor,
} from '@/lib/contact-door';

describe('contact door bridge', () => {
  it('counts each request, keeps its door and tells the listeners', () => {
    const listener = vi.fn();
    const stop = subscribeContactDoor(listener);
    const before = contactDoorAsk();
    showContactForm();
    expect(contactDoorAsk()).toEqual({
      count: before.count + 1,
      door: 'message',
    });
    showContactDoor('book');
    expect(contactDoorAsk()).toEqual({ count: before.count + 2, door: 'book' });
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });

  it('replaces the snapshot on each ask, never mutates it', () => {
    const first = contactDoorAsk();
    showContactDoor('ai');
    const second = contactDoorAsk();
    expect(second).not.toBe(first);
    expect(contactDoorAsk()).toBe(second);
  });

  it('stops telling a listener that unsubscribed', () => {
    const listener = vi.fn();
    subscribeContactDoor(listener)();
    showContactForm();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('keepFocus', () => {
  it('moves focus to the tab of the door an agent opened', () => {
    document.body.innerHTML =
      '<a id="door-message-tab" href="#x">m</a><a id="door-book-tab" href="#y">b</a><button id="o" hidden>o</button>';
    const opener = document.getElementById('o');
    if (!opener) throw new Error('missing opener');
    opener.checkVisibility = () => false;
    showContactForm();
    keepFocus(opener);
    expect(document.activeElement?.id).toBe('door-message-tab');
    showContactDoor('book');
    keepFocus(opener);
    expect(document.activeElement?.id).toBe('door-book-tab');
  });

  it('leaves focus alone when the opener is still shown', () => {
    document.body.innerHTML =
      '<a id="door-message-tab" href="#x">m</a><button id="o">o</button>';
    const opener = document.getElementById('o');
    if (!opener) throw new Error('missing opener');
    opener.checkVisibility = () => true;
    keepFocus(opener);
    expect(document.activeElement?.id).not.toBe('door-message-tab');
  });

  it('moves focus to the tab when the dialog opened that door itself', () => {
    document.body.innerHTML =
      '<a id="door-book-tab" href="#y">b</a><button id="o">o</button>';
    const opener = document.getElementById('o');
    if (!opener) throw new Error('missing opener');
    opener.checkVisibility = () => true;
    showContactDoor('book');
    keepFocus(opener, true);
    expect(document.activeElement?.id).toBe('door-book-tab');
  });
});

describe('openDoorOrUrl', () => {
  it('answers the door URL of the locale away from the contact page', () => {
    const before = contactDoorAsk().count;
    expect(openDoorOrUrl('en', '/pricing', 'book')).toBe('/contact?door=book');
    expect(openDoorOrUrl('es', '/es', 'book')).toBe('/es/contacto?door=book');
    expect(openDoorOrUrl('en', '/pricing', 'message')).toBe('/contact');
    expect(contactDoorAsk().count).toBe(before);
  });

  it('opens the door in place on the contact page and answers null', () => {
    const before = contactDoorAsk().count;
    expect(openDoorOrUrl('en', '/contact', 'book')).toBeNull();
    expect(contactDoorAsk()).toEqual({ count: before + 1, door: 'book' });
    expect(openDoorOrUrl('es', '/es/contacto', 'message')).toBeNull();
    expect(contactDoorAsk().door).toBe('message');
  });
});
