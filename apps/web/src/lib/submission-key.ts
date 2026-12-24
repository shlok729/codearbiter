/**
 * The Idempotency-Key for the next submission. It stays the same while the same
 * code is retried, so a reply lost on the way back cannot create a second
 * submission. A change to the code, or an accepted submission, ends it.
 */
export function submissionKeys(newKey: () => string = () => crypto.randomUUID()) {
  let current: { content: string; key: string } | null = null;
  return {
    keyFor(content: string): string {
      if (current?.content !== content) current = { content, key: newKey() };
      return current.key;
    },
    accepted(): void {
      current = null;
    },
  };
}
