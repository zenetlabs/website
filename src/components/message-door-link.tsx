import { useHydrated } from '@tanstack/react-router';
import type { MouseEvent, ReactNode } from 'react';
import { doorPanelId, doorTabId, showContactForm } from '@/lib/contact-door';
import { isPlainClick } from '@/lib/plain-click';
import { track } from '@/lib/track';

// A link to the contact page's message door: once hydrated a plain click opens
// that door and focuses its tab; before, it jumps to the panel.
export function MessageDoorLink({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const hydrated = useHydrated();

  function openMessage(event: MouseEvent<HTMLAnchorElement>) {
    if (!hydrated || !isPlainClick(event)) return;
    event.preventDefault();
    track('cta_click', { cta_id: 'contact_door_message' });
    showContactForm();
    document.getElementById(doorTabId('message'))?.focus();
  }

  return (
    <a
      href={`#${doorPanelId('message')}`}
      onClick={openMessage}
      className={className}
    >
      {children}
    </a>
  );
}
