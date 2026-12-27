import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Llm } from "../src/ai/llm.js";

let srv: Server; let url: string; const seen: { model: string; tuned: boolean }[] = [];
beforeAll(async () => {
  srv = createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
    const body = JSON.parse(b); seen.push({ model: body.model, tuned: "response_format" in body });
    const say = (code: number, content: string) => { r.writeHead(code, { "content-type": "application/json" }); r.end(code === 200 ? JSON.stringify({ choices: [{ message: { content } }] }) : content); };
    if (body.model === "busy") say(429, "quota"); else if (body.model === "strict" && "response_format" in body) say(400, "unknown field"); else if (body.model === "slow") setTimeout(() => say(200, "{}"), 3000); else say(200, 'Sure! ```json\n{"abusive": true}\n```');
  }); });
  await new Promise<void>((r) => srv.listen(0, r)); url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => { srv.closeAllConnections(); srv.close(); });
const llm = (models: string) => new Llm({ LLM_BASE_URL: url, LLM_API_KEY: "k", LLM_MODELS: models });

it("moves on from a rate-limited model, rests it, and retries without optional parameters", async () => {
  const l = llm("busy,strict");
  expect(await l.json("s", {}, 3000)).toEqual({ abusive: true }); expect(seen.map((s) => s.model)).toEqual(["busy", "strict", "strict"]); expect(seen.at(-1)!.tuned).toBe(false);
  await l.json("s", {}, 3000); expect(seen.filter((s) => s.model === "busy")).toHaveLength(1);
});
it("gives up on time instead of hanging, and is off without keys", async () => {
  const t = Date.now(); expect(await llm("slow").json("s", {}, 600)).toBeNull(); expect(Date.now() - t).toBeLessThan(1200);
  expect(new Llm({}).enabled).toBe(false); expect(await new Llm({}).json("s", {}, 500)).toBeNull();
});
