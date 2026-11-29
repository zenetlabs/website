import type { TurnstileInstance } from '@marsidev/react-turnstile';
import { lazy, type ReactNode, type Ref, Suspense, useId } from 'react';
import { TEXT_LINK } from '@/components/ui';
import { BOOKING_LIMITS } from '@/lib/booking-limits';
import { legalEntity } from '@/lib/content';
import { type Locale, messages } from '@/lib/i18n';
import { pagePath } from '@/lib/page-registry';
import { PUBLIC_EMAIL, SITE } from '@/lib/site';
import type { ChallengeAction } from '@/lib/track';

export const CONTROL =
  'min-h-12 w-full rounded-input border border-border bg-bg px-3.5 py-3 text-base';

const ALERT =
  'rounded-input border-2 border-fg px-4 py-3 text-ui-m outline-hidden';

export function Field({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-ui-m font-medium text-fg">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

type DetailKey = 'name' | 'email' | 'company' | 'topic';

// The name, email, company and topic of a booking, for the page, the chat card and the WebMCP dialog.
export function BookingDetailsFields({
  labels,
  defaults,
  topicRows,
}: {
  labels: Record<DetailKey, string>;
  defaults?: Partial<Record<DetailKey, string>>;
  topicRows: number;
}) {
  return (
    <>
      <Field label={labels.name}>
        {(id) => (
          <input
            id={id}
            name="name"
            required
            maxLength={BOOKING_LIMITS.name}
            autoComplete="name"
            defaultValue={defaults?.name}
            className={CONTROL}
          />
        )}
      </Field>
      <Field label={labels.email}>
        {(id) => (
          <input
            id={id}
            name="email"
            type="email"
            required
            maxLength={BOOKING_LIMITS.email}
            autoComplete="email"
            defaultValue={defaults?.email}
            className={CONTROL}
          />
        )}
      </Field>
      <Field label={labels.company}>
        {(id) => (
          <input
            id={id}
            name="company"
            maxLength={BOOKING_LIMITS.company}
            autoComplete="organization"
            defaultValue={defaults?.company}
            className={CONTROL}
          />
        )}
      </Field>
      <Field label={labels.topic}>
        {(id) => (
          <textarea
            id={id}
            name="topic"
            required
            minLength={BOOKING_LIMITS.topicMin}
            maxLength={BOOKING_LIMITS.topicMax}
            rows={topicRows}
            defaultValue={defaults?.topic}
            className={`${CONTROL} resize-y`}
          />
        )}
      </Field>
    </>
  );
}

export function Honeypot({ label }: { label: string }) {
  return (
    <div aria-hidden="true" className="sr-only">
      <label>
        {label}
        <input
          name="website"
          tabIndex={-1}
          autoComplete="off"
          maxLength={200}
        />
      </label>
    </div>
  );
}

export function ConsentCheckbox({
  locale,
  template,
  linkText,
}: {
  locale: Locale;
  template: string;
  linkText: string;
}) {
  const [before, after] = template
    .replace('{legalName}', legalEntity(locale).legalName)
    .split('{privacyLink}');
  return (
    <label className="flex items-start gap-3 text-ui-s text-fg-soft">
      <input
        type="checkbox"
        name="consent"
        required
        className="mt-0.5 size-5 shrink-0 accent-accent"
      />
      <span>
        {before}
        <a href={pagePath(locale, 'privacy')} className={TEXT_LINK}>
          {linkText}
        </a>
        {after}
      </span>
    </label>
  );
}

// The widget and its library only load once the visitor engages with the form.
const TurnstileWidget = lazy(() => import('@/components/turnstile-widget'));

export function LazyTurnstile({
  engaged,
  action,
  locale,
  instance,
  onToken,
  onError,
  onLoad,
  onInteractive,
  hint = messages[locale].challenge.interactive,
  options,
}: {
  engaged: boolean;
  action: ChallengeAction;
  locale: Locale;
  instance: Ref<TurnstileInstance | undefined>;
  onToken: (token: string) => void;
  onError: (code: string) => void;
  onLoad?: () => void;
  onInteractive?: (active: boolean) => void;
  hint?: string | null;
  options?: { appearance?: 'interaction-only'; execution?: 'execute' };
}) {
  if (!engaged) return null;
  return (
    <Suspense fallback={null}>
      <TurnstileWidget
        instance={instance}
        // One per action: two widgets on a page (the contact form and the
        // booking form) must not share the default id.
        id={`turnstile-${action}`}
        siteKey={SITE.turnstileSiteKey}
        options={{
          action,
          theme: 'light',
          language: locale,
          size: 'flexible',
          // Cloudflare's defaults, pinned: the on-demand panels count their
          // errors against these retries (see use-challenge-on-demand.ts).
          retry: 'auto',
          retryInterval: 8000,
          ...options,
        }}
        action={action}
        hint={hint}
        onWidgetLoad={onLoad}
        onSuccess={onToken}
        onExpire={() => onToken('')}
        onError={onError}
        onInteractive={onInteractive}
      />
    </Suspense>
  );
}

export function FormAlert({
  alertRef,
  children,
}: {
  alertRef: Ref<HTMLParagraphElement>;
  children: ReactNode;
}) {
  return (
    <p ref={alertRef} role="alert" tabIndex={-1} className={ALERT}>
      {children}{' '}
      <a href={`mailto:${PUBLIC_EMAIL}`} className={TEXT_LINK}>
        {PUBLIC_EMAIL}
      </a>
      .
    </p>
  );
}
