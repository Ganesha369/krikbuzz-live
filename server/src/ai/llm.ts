/** Minimal client for any OpenAI-compatible provider, falling through a chain of models. */
interface Target { provider: string; url: string; key: string; model: string; coolUntil: number; fails: number }
const list = (v: string | undefined, d: string) => (v || d).split(",").map((s) => s.trim()).filter(Boolean);

function targets(e: NodeJS.ProcessEnv): Target[] {
  const out: Target[] = [];
  const add = (provider: string, url: string, key: string | undefined, models: string[]) => {
    if (key) for (const model of models) out.push({ provider, url, key, model, coolUntil: 0, fails: 0 });
  };
  add("custom", e.LLM_BASE_URL ?? "", e.LLM_BASE_URL ? e.LLM_API_KEY || "none" : undefined, list(e.LLM_MODELS, ""));
  add("gemini", "https://generativelanguage.googleapis.com/v1beta/openai", e.GEMINI_API_KEY, list(e.GEMINI_MODELS, "gemini-3.5-flash-lite,gemini-3.1-flash-lite"));
  add("groq", "https://api.groq.com/openai/v1", e.GROQ_API_KEY, list(e.GROQ_MODELS, "openai/gpt-oss-20b,openai/gpt-oss-120b"));
  add("openrouter", "https://openrouter.ai/api/v1", e.OPENROUTER_API_KEY, list(e.OPENROUTER_MODELS, "openrouter/free"));
  return out;
}

export class Llm {
  private chain: Target[];
  private stats = { calls: 0, ok: 0, lastModel: null as string | null, lastOkAt: null as string | null, lastError: null as string | null };
  constructor(env: NodeJS.ProcessEnv = process.env) { this.chain = targets(env); }
  get enabled() { return this.chain.length > 0; }
  /** Safe to show publicly: model names and error text, never keys. */
  status() { return { enabled: this.enabled, ...this.stats, models: this.chain.map((t) => ({ model: `${t.provider}/${t.model}`, resting: t.coolUntil > Date.now() })) }; }

  /** Returns parsed JSON, or null if every model failed or time ran out. Never throws. */
  async json(system: string, data: unknown, timeoutMs: number, maxTokens = 1200): Promise<any | null> {
    const deadline = Date.now() + timeoutMs;
    const ready = this.chain.filter((t) => t.coolUntil <= Date.now());
    for (const [i, t] of ready.entries()) {
      const left = deadline - Date.now();
      if (left < 250) return null;
      const slice = i < ready.length - 1 ? left * 0.7 : left; // keep some time for the next model
      this.stats.calls++;
      try {
        let res = await this.post(t, system, data, slice, maxTokens, true);
        // Some models reject the optional parameters: retry with the bare minimum.
        if (res.status === 400) res = await this.post(t, system, data, Math.max(250, deadline - Date.now()), maxTokens, false);
        if (!res.ok) { this.rest(t, res.status, Number(res.headers.get("retry-after")) * 1000, await res.text()); continue; }
        const text: string = ((await res.json()) as any).choices?.[0]?.message?.content ?? "";
        const parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
        t.fails = 0;
        this.stats.ok++; this.stats.lastModel = `${t.provider}/${t.model}`; this.stats.lastOkAt = new Date().toISOString();
        return parsed;
      } catch (err) {
        this.stats.lastError = `${t.provider}/${t.model}: ${(err as Error).message.slice(0, 120)}`;
      }
    }
    return null;
  }

  private rest(t: Target, status: number, retryAfter: number, body: string) {
    t.fails++;
    const backoff = status === 429 || status >= 500 ? Math.min(60_000 * 2 ** (t.fails - 1), 3_600_000) : 600_000;
    t.coolUntil = Date.now() + (retryAfter || backoff);
    this.stats.lastError = `${t.provider}/${t.model}: HTTP ${status} ${body.replace(/\s+/g, " ").slice(0, 160)}`;
    console.warn("[llm]", this.stats.lastError);
  }

  private post(t: Target, system: string, data: unknown, timeout: number, maxTokens: number, tuned: boolean) {
    return fetch(`${t.url}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(Math.ceil(timeout)),
      headers: { "content-type": "application/json", authorization: `Bearer ${t.key}` },
      body: JSON.stringify({
        model: t.model, max_tokens: maxTokens,
        messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify(data) }],
        ...(tuned ? { temperature: 0.7, response_format: { type: "json_object" }, reasoning_effort: "low" } : {}),
      }),
    });
  }
}
