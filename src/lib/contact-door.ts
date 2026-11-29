import type { MouseEvent } from 'react';
import type { ContactDoorId } from '@/content/types';
import type { Locale } from '@/lib/i18n';
import { bookingHref, navHref } from '@/lib/nav';
import { isPlainClick } from '@/lib/plain-click';

// The bridge from the agents (chat, voice, WebMCP) to the contact page's doors:
// when one of them points at the message box or the booking tool, the page
// opens that door. Off the contact page nobody listens, so a request is a
// no-op there.

export const doorTabId = (id: ContactDoorId) => `door-${id}-tab`;
export const doorPanelId = (id: ContactDoorId) => `door-${id}`;

export type DoorAsk = { readonly count: number; readonly door: ContactDoorId };

export const NO_ASK: DoorAsk = { count: 0, door: 'message' };

let ask: DoorAsk = NO_ASK;
const listeners = new Set<() => void>();

export function subscribeContactDoor(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function contactDoorAsk(): DoorAsk {
  return ask;
}

export function showContactDoor(door: ContactDoorId): void {
  ask = { count: ask.count + 1, door };
  for (const listener of listeners) listener();
}

export function showContactForm(): void {
  showContactDoor('message');
}

export function onContact(locale: Locale, pathname: string): boolean {
  return pathname === navHref(locale, { page: 'contact' });
}

// Opens a door in place when the visitor is already on the contact page (a
// navigation would throw away what they typed) and answers null; anywhere else
// answers the URL of that door for the caller to go to.
export function openDoorOrUrl(
  locale: Locale,
  pathname: string,
  door: ContactDoorId,
): string | null {
  if (onContact(locale, pathname)) {
    showContactDoor(door);
    return null;
  }
  return door === 'book'
    ? bookingHref(locale)
    : navHref(locale, { page: 'contact' });
}

// A link to a door (a real link, for no JavaScript and modified clicks): on
// the contact page a plain click opens that door in place instead of loading
// the page again.
export function openDoorOnClick(
  locale: Locale,
  door: ContactDoorId,
  event: MouseEvent<HTMLAnchorElement>,
): void {
  if (!isPlainClick(event)) return;
  if (openDoorOrUrl(locale, window.location.pathname, door) === null)
    event.preventDefault();
}

// A dialog closing returns focus to its opener. When the dialog itself opened
// a door in place (`door`), or an agent has since switched doors and hidden
// that opener (focus would fall to the page), it goes to the tab of the door
// last opened instead.
export function keepFocus(opener: HTMLElement | null, door = false): void {
  if (!door && (!opener || (opener.isConnected && shown(opener)))) return;
  document.getElementById(doorTabId(ask.door))?.focus();
}

function shown(element: HTMLElement): boolean {
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility()
    : true;
}
