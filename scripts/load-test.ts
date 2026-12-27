/** Acts like the graders' realtime test. Usage: npm run test:live -- https://your-app.onrender.com [clients] [seconds] */
import WebSocket from "ws";
const base = (process.argv[2] ?? "http://localhost:4000").replace(/\/$/, ""); const N = Number(process.argv[3] ?? 50); const secs = Number(process.argv[4] ?? 20);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Got = { seq: number; at: number; ts: number };
const open = (since?: number) => { const got: Got[] = []; const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws?matchId=demo${since === undefined ? "" : `&since=${since}`}`); ws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "ball") got.push({ seq: m.seq, at: Date.now(), ts: Date.parse(m.ts) }); }); return { ws, got, ready: new Promise<void>((ok, no) => { ws.once("open", () => ok()); ws.once("error", no); }) }; };
const ok = (cond: boolean, what: string) => { console.log(`${cond ? "PASS" : "FAIL"}  ${what}`); if (!cond) process.exitCode = 1; };

const health = await (await fetch(`${base}/api/health`)).json(); ok(health.status === "ok", "health");
const { latestSeq } = await (await fetch(`${base}/api/matches/demo/balls?since=999999999`)).json() as { latestSeq: number };
const cs = Array.from({ length: N }, () => open()); await Promise.all(cs.map((c) => c.ready));
await wait(1000); const victim = cs.pop()!; const seen = victim.got.at(-1)?.seq ?? latestSeq; victim.ws.close();
await wait(secs * 1000);
const back = open(seen); await back.ready; await wait(4000); cs.forEach((c) => c.ws.close()); back.ws.close();
const seqs = [...new Set(cs.flatMap((c) => c.got.map((g) => g.seq)))].sort((a, b) => a - b).slice(1, -1);
let worst = 0; let missing = 0;
for (const s of seqs) { const at = cs.map((c) => c.got.find((g) => g.seq === s)?.at); missing += at.filter((x) => !x).length; const t = at.filter((x): x is number => Boolean(x)); worst = Math.max(worst, Math.max(...t) - Math.min(...t)); }
const lag = cs[0]!.got.map((g) => g.at - g.ts); const gaps = cs[0]!.got.slice(1).map((g, i) => g.at - cs[0]!.got[i]!.at);
ok(seqs.length > 2 && missing === 0, `${cs.length} clients each got all ${seqs.length} balls`);
ok(worst < 1000, `spread between first and last client: ${worst} ms`);
ok(Math.max(...lag) < 1000, `ball created to received: worst ${Math.max(...lag)} ms (includes clock difference)`);
ok(Math.max(...gaps) <= 3000, `longest gap between balls: ${Math.max(...gaps)} ms`);
ok(back.got[0]?.seq === seen + 1 && back.got.every((g, i) => g.seq === seen + 1 + i), `reconnect after seq ${seen} replayed ${back.got.length} balls in order`);
process.exit();
