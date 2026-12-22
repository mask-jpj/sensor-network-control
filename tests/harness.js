const cases = [];
const notes = [];
export const note = (text) => notes.push(text);
export const test = (name, run) => cases.push({ name, run });

export function ok(value, message = 'expected a truthy value') {
  if (!value) throw new Error(message);
}

export function equal(actual, expected, message = '') {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${message} expected ${b}, got ${a}`.trim());
}

export function near(actual, expected, tolerance, message = '') {
  if (Math.abs(actual - expected) > tolerance) throw new Error(`${message} expected about ${expected}, got ${actual}`.trim());
}

export async function runAll() {
  let failed = 0;
  const lines = [];
  for (const { name, run } of cases) {
    try {
      await run();
      lines.push(`PASS  ${name}`, ...notes.splice(0).map((n) => `      ${n}`));
    } catch (error) {
      failed++;
      lines.push(`FAIL  ${name}`, ...notes.splice(0).map((n) => `      ${n}`), `      ${error.stack ?? error}`);
    }
  }
  return { lines, failed, total: cases.length };
}
