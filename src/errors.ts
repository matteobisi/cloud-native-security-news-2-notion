/**
 * Describe a failure including its cause. Node's `fetch` reports TLS and DNS
 * problems as a bare "fetch failed" and keeps the reason in `cause`, so without
 * this every network failure looks identical.
 */
export function describeError(error: unknown): string {
  const err = error as Error & { cause?: { code?: string; message?: string } };
  const cause = err?.cause;
  const detail = cause?.code ?? cause?.message;
  const message = err?.message ?? String(error);
  return detail && !message.includes(detail) ? `${message} (${detail})` : message;
}
