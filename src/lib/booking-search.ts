export function textParam(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function requestedSlot(search: Record<string, unknown>): number | null {
  const { slot } = search;
  const start = typeof slot === 'string' ? Number(slot) : slot;
  return typeof start === 'number' && Number.isSafeInteger(start)
    ? start
    : null;
}
