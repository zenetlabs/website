// Text helpers the chat guards and the message reads share.

// Lower case without accents: "Miércoles" and "miercoles" read the same. Each
// accented letter is one code unit before and after, so indices carry over.
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// The same fold, one code unit for one code unit, so a position found in it
// is the same position in the original: an accented letter becomes its base
// letter, and anything that would change length (an emoji's variation
// selector, a keycap mark, a letter that lower-cases to two) stays as it is.
export function foldInPlace(text: string): string {
  let out = '';
  for (const unit of text) {
    const lower = unit.toLowerCase();
    const base = lower.normalize('NFD').replace(/\p{M}/gu, '');
    out +=
      unit.length !== 1 || lower.length !== 1
        ? unit
        : base.length === 1
          ? base
          : lower;
  }
  return out;
}

// A whole word or phrase, as a pattern: no letter or digit on either side.
export function wordPattern(needle: string, flags = 'u'): RegExp {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, flags);
}

export function hasWord(haystack: string, needle: string): boolean {
  return wordPattern(needle).test(haystack);
}

export const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

// The addresses in a text, lowercased: what the visitor typed may be shown back.
export function emailsIn(text: string): string[] {
  return (text.match(EMAIL) ?? []).map((address) => address.toLowerCase());
}

// Misspelt webmail domains and the one meant. Exact matches only, and no
// domain that serves real mail (yahoo.co.uk, live.co.uk, ymail.com).
const WEBMAIL_TYPOS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    'gmail.com':
      'gmial.com gmal.com gmai.com gamil.com gmali.com gmaill.com gnail.com gmail.co gmail.cm gmail.con gmail.cmo',
    'hotmail.com':
      'hotmial.com hotmal.com hotmai.com hotmil.com hotamil.com homail.com htomail.com hotmail.co hotmail.con',
    'outlook.com':
      'outlok.com outloo.com outllok.com otulook.com outlook.co outlook.con',
    'yahoo.com': 'yaho.com yahooo.com yhaoo.com yahoo.co yahoo.con',
    'icloud.com': 'iclod.com icoud.com iclould.com icloud.co icloud.con',
    'live.com': 'live.co live.con live.cmo',
  }).flatMap(([meant, typos]) =>
    typos.split(' ').map((typo): [string, string] => [typo, meant]),
  ),
);

// The domain the visitor meant, when an address ends in a known misspelling.
export function intendedDomain(email: string): string | null {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  return WEBMAIL_TYPOS.get(domain) ?? null;
}
