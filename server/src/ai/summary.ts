import type { Innings } from "../cricket.js";
import { oversText, rate } from "../cricket.js";
import type { Llm } from "./llm.js";
import { isGrounded, oneLine } from "./guard.js";

export interface Summary { run: number; innings: number; team: string; score: string; summary: string; highlights: [string, string, string]; source: "ai" | "template" }

/** Code picks the three moments and writes a plain version. The LLM may only reword them. */
export function plainSummary(inn: Innings, run: number, result: string | null): Summary & { facts: string[] } {
  const bat = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]!;
  const bowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]!;
  const over = [...inn.overs].sort((a, b) => b.runs - a.runs)[0]!;
  const score = `${inn.runs}/${inn.wickets}`;
  const summary = `${inn.battingTeam} finished on ${score} in ${oversText(inn.legalBalls)} overs, a run rate of ${rate(inn.runs, inn.legalBalls).toFixed(2)}.${result ? ` ${result}.` : ` ${inn.bowlingTeam} need ${inn.runs + 1} to win.`}`;
  const highlights: [string, string, string] = [
    `${bat.name} top-scored with ${bat.runs} off ${bat.balls} balls, with ${bat.fours} fours and ${bat.sixes} sixes.`,
    `${bowl.name} was the pick of the bowlers with ${bowl.wickets}/${bowl.runs} in ${oversText(bowl.legalBalls)} overs.`,
    `Over ${over.over} was the biggest of the innings, ${over.runs} runs off ${over.bowler}.`,
  ];
  return { run, innings: inn.number, team: inn.battingTeam, score, summary, highlights, source: "template", facts: [summary, ...highlights] };
}

export async function writeSummary(llm: Llm, inn: Innings, run: number, result: string | null): Promise<Summary> {
  const { facts, ...plain } = plainSummary(inn, run, result);
  const res = await llm.json(
    `Rewrite these cricket innings facts with more life. Keep every number and name exactly as given, and add no other number, name or claim.
Return JSON {"summary": one or two sentences under 220 characters, "highlights": [three sentences under 130 characters, in the same order]}.`,
    { summary: facts[0], highlights: facts.slice(1) }, 15_000, 1200);
  const text = oneLine(res?.summary, 260);
  const hs = Array.isArray(res?.highlights) && res.highlights.length === 3 ? res.highlights.map((h: unknown) => oneLine(h, 160)) : null;
  // Each highlight is checked against its own fact, so numbers can't migrate between them.
  if (!text || !isGrounded(text, facts[0]) || !hs || !hs.every((h: string | null, i: number) => h && isGrounded(h, facts[i + 1]))) return plain;
  return { ...plain, summary: text, highlights: hs as [string, string, string], source: "ai" };
}
