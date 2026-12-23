const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;

function isBlank(byte: number | undefined): boolean {
  return byte === SPACE || byte === TAB || byte === CR;
}

/** Index just past the last byte of `data[start, end)` that is not trailing whitespace. */
function trimEnd(data: Uint8Array, start: number, end: number, newlines: boolean): number {
  while (end > start && (isBlank(data[end - 1]) || (newlines && data[end - 1] === LF))) end--;
  return end;
}

/**
 * Compares program output with the expected output. Trailing whitespace on each
 * line and at the end of the output is ignored; everything else must match
 * exactly. Works on bytes, so output that is not valid UTF-8 is safe.
 */
export function outputsMatch(actual: Uint8Array, expected: Uint8Array): boolean {
  const actualEnd = trimEnd(actual, 0, actual.length, true);
  const expectedEnd = trimEnd(expected, 0, expected.length, true);
  let a = 0;
  let e = 0;

  while (a < actualEnd && e < expectedEnd) {
    const actualLine = lineEnd(actual, a, actualEnd);
    const expectedLine = lineEnd(expected, e, expectedEnd);
    const actualText = actual.subarray(a, trimEnd(actual, a, actualLine, false));
    const expectedText = expected.subarray(e, trimEnd(expected, e, expectedLine, false));
    if (Buffer.compare(actualText, expectedText) !== 0) return false;
    a = actualLine + 1;
    e = expectedLine + 1;
  }
  return a >= actualEnd && e >= expectedEnd;
}

function lineEnd(data: Uint8Array, start: number, end: number): number {
  const index = data.indexOf(LF, start);
  return index === -1 || index > end ? end : index;
}
