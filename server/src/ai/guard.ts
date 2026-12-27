/** Checks that a model's sentence says nothing the supplied facts do not. */
const WORDS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifty: 50, hundred: 100, century: 100 };

export function numbersIn(text: string): string[] {
  const digits = text.match(/\d+(?:\.\d+)?/g) ?? [];
  const words = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w in WORDS && w !== "one").map((w) => String(WORDS[w]));
  return [...digits, ...words].map((n) => String(Number(n)));
}

/** Every number must appear in the facts, and every capitalised name must too. */
export function isGrounded(text: string, facts: unknown): boolean {
  const source = JSON.stringify(facts);
  const allowed = new Set(numbersIn(source));
  if (!numbersIn(text).every((n) => allowed.has(n))) return false;
  const known = new Set((source.toLowerCase().match(/[a-z]+/g) ?? []));
  // A capital at the start of a sentence is not evidence of a name.
  const names = [...text.matchAll(/\b[A-Z][a-z]+/g)].filter((m) => !/(^|[.!?:;]\s*["“]?)$/.test(text.slice(0, m.index))).map((m) => m[0].toLowerCase());
  return names.every((n) => known.has(n));
}

export const oneLine = (s: unknown, max = 160): string | null => {
  if (typeof s !== "string") return null;
  const t = s.replace(/\s+/g, " ").trim();
  return t && t.length <= max ? t : null;
};
