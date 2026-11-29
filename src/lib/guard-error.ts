// The reasons a public browser POST is turned away before any work is done.
export type GuardError =
  | 'origin'
  | 'unsupported'
  | 'rate'
  | 'too-large'
  | 'invalid'
  | 'captcha'
  | 'unavailable';

// The HTTP status of each, shared by every endpoint that gates a POST.
export const GUARD_STATUS = {
  origin: 403,
  unsupported: 415,
  rate: 429,
  'too-large': 413,
  invalid: 400,
  captcha: 403,
  unavailable: 503,
} as const satisfies Record<GuardError, number>;
