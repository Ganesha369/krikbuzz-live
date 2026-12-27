import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Ball, Bucket } from "../../server/src/types.ts";
import { current, nextOver, oversText, rate, scoreOf, type MatchState } from "../../server/src/cricket.ts";
import { api, type User } from "./api.ts";
import type { Match, Summary } from "./useMatch.ts";

const chipText = (b: Ball) => b.wicket ? "W" : b.extraType === "wide" ? (b.runs > 1 ? `${b.runs}wd` : "wd") : b.extraType === "noball" ? (b.batRuns ? `${b.batRuns}nb` : "nb") : b.extraType === "bye" ? `${b.runs}b` : b.extraType === "legbye" ? `${b.runs}lb` : String(b.runs);
const chipName = (b: Ball) => b.wicket ? `wicket, ${b.wicket.kind}` : b.extraType ? `${b.runs} ${b.extraType}` : b.runs === 0 ? "no run" : `${b.runs} run${b.runs > 1 ? "s" : ""}`;
export const Chip = ({ b }: { b: Ball }) => <span className={`chip ${b.wicket ? "w" : b.batRuns === 6 ? "six" : b.batRuns === 4 ? "four" : b.extraType ? "x" : b.runs ? "" : "dot"}`}><span aria-hidden>{chipText(b)}</span><span className="sr">{chipName(b)}</span></span>;

export function Board({ m, s }: { m: Match; s: MatchState }) {
  const inn = current(s); const sc = scoreOf(s); const first = s.innings.length > 1 ? s.innings[0]! : null;
  const lastBall = m.balls.at(-1); const over = lastBall ? m.balls.filter((b) => b.innings === lastBall.innings && b.over === lastBall.over) : [];
  const on = inn.batters.filter((b) => b.batting); const bowler = inn.bowlers.find((b) => b.name === (s.bowler ?? s.lastBowler));
  const need = sc.target ? sc.target - sc.runs : 0; const left = s.overs * 6 - sc.legalBalls;
  return (
    <section className="board" aria-label="Scoreboard">
      <div className="board-main">
        <div>
          <h1>{inn.battingTeam}</h1>
          <p className="score"><span key={`${sc.runs}/${sc.wickets}`} className="tick">{sc.runs}<i>/</i>{sc.wickets}</span></p>
        </div>
        <dl className="rates">
          <div><dt>Overs</dt><dd>{sc.overs}</dd></div>
          <div><dt>Run rate</dt><dd>{sc.runRate.toFixed(2)}</dd></div>
          {sc.target && <div><dt>Needed rate</dt><dd>{sc.requiredRate?.toFixed(2) ?? "–"}</dd></div>}
        </dl>
      </div>
      <p className="situation">{s.result ? `${s.result}.${m.info?.status === "live" ? " Next match starts in a moment." : ""}` : inn.complete ? `Innings over. ${inn.bowlingTeam} need ${inn.runs + 1} to win.` : first ? `Need ${need} from ${left} ball${left === 1 ? "" : "s"}. ${first.battingTeam} made ${first.runs}/${first.wickets}.` : `Batting first against ${inn.bowlingTeam}.`}</p>
      <div className="seam" aria-hidden />
      <div className="over" aria-label={lastBall ? `Over ${lastBall.over}` : "This over"}>
        <span className="over-label">{lastBall ? `Over ${lastBall.over}` : "First ball soon"}</span>
        <span className="chips">{over.map((b) => <Chip key={b.seq} b={b} />)}{Array.from({ length: Math.max(0, 6 - over.filter((b) => b.legal).length) }, (_, i) => <span key={i} className="chip empty" aria-hidden />)}</span>
      </div>
      <div className="crease">
        {on.map((b) => <p key={b.name}><span>{b.name}{b.name === s.striker && !inn.complete && <span className="strike" title="On strike"> on strike</span>}</span><b>{b.runs} <small>({b.balls})</small></b></p>)}
        {bowler && <p className="bowl"><span>{bowler.name}</span><b>{bowler.wickets}/{bowler.runs} <small>({oversText(bowler.legalBalls)})</small></b></p>}
      </div>
    </section>
  );
}

const SummaryCard = ({ s }: { s: Summary }) => (
  <article className="summary"><h3>{s.team} innings: {s.score}</h3><p>{s.summary}</p><ol>{s.highlights.map((h) => <li key={h}>{h}</li>)}</ol>{s.source === "ai" && <p className="by">Written by AI from the ball data</p>}</article>
);

export function Feed({ m }: { m: Match }) {
  const [shown, setShown] = useState(30);
  const list = [...m.balls].reverse();
  const visible = list.slice(0, shown);
  return (
    <section id="live" aria-labelledby="h-live"><h2 id="h-live">Ball by ball</h2>
      {m.summaries[0] && <SummaryCard s={m.summaries[0]} />}
      {!list.length ? <Empty>{m.info?.status === "upcoming" ? "This match hasn't started. Balls will appear here when it does." : "Waiting for the next ball."}</Empty> :
        <ol className="feed">{visible.map((b, i) => {
          const start = visible[i - 1]; const newOver = !start || start.over !== b.over || start.innings !== b.innings;
          return [newOver && <li key={`o${b.innings}-${b.over}`} className="over-head"><span>Over {b.over}</span><span>{b.battingTeam} {b.score.runs}/{b.score.wickets}</span></li>,
            <li key={b.seq} className={b.wicket ? "is-w" : ""}><span className="at">{b.over - 1}.{b.ball}</span><Chip b={b} /><p>{b.commentary}</p></li>];
        })}</ol>}
      {list.length > shown && <button className="quiet wide" onClick={() => setShown(shown + 60)}>Show earlier balls</button>}
    </section>
  );
}

export function Scorecard({ s }: { s: MatchState }) {
  const [pick, setPick] = useState<number | null>(null);
  const inn = s.innings.find((i) => i.number === pick) ?? current(s);
  return (
    <section id="card" aria-labelledby="h-card"><h2 id="h-card">Scorecard</h2>
      {s.innings.length > 1 && <div className="seg" role="group" aria-label="Innings">{s.innings.map((i) => <button key={i.number} aria-pressed={i === inn} onClick={() => setPick(i.number)}>{i.battingTeam}</button>)}</div>}
      <table><caption className="sr">{inn.battingTeam} batting</caption><thead><tr><th scope="col">Batting</th><th scope="col">R</th><th scope="col">B</th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
        <tbody>{inn.batters.map((b) => <tr key={b.name}><th scope="row">{b.name}<small>{b.out ?? "not out"}</small></th><td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.balls ? ((b.runs * 100) / b.balls).toFixed(0) : "–"}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">Extras</th><td><b>{inn.extras.total}</b></td><td colSpan={4}>wd {inn.extras.wides}, nb {inn.extras.noballs}, b {inn.extras.byes}, lb {inn.extras.legbyes}</td></tr></tfoot></table>
      <table><caption className="sr">{inn.bowlingTeam} bowling</caption><thead><tr><th scope="col">Bowling</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col"><abbr title="Runs per over">Econ</abbr></th></tr></thead>
        <tbody>{inn.bowlers.map((b) => <tr key={b.name}><th scope="row">{b.name}</th><td>{oversText(b.legalBalls)}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{b.legalBalls ? rate(b.runs, b.legalBalls).toFixed(1) : "–"}</td></tr>)}</tbody></table>
      {inn.fallOfWickets.length > 0 && <p className="fow"><b>Fall of wickets</b> {inn.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${f.player}, ${f.overs})`).join("; ")}</p>}
    </section>
  );
}

interface Pred { run: number; innings: number; over: number; bucket: Bucket; points: number | null; actualRuns: number | null }
const BUCKETS: [Bucket, string][] = [["0-5", "Quiet"], ["6-10", "Steady"], ["11+", "Big over"]];
export function Predict({ m, s, user, needLogin }: { m: Match; s: MatchState; user: User | null; needLogin: () => void }) {
  const [mine, setMine] = useState<Pred[]>([]); const [busy, setBusy] = useState<Bucket | null>(null); const [note, setNote] = useState("");
  const n = nextOver(s); const saved = mine.find((p) => p.run === n.run && p.innings === n.innings && p.over === n.over);
  const reload = () => { if (user && m.info) api(`/matches/${m.info.id}/predictions`).then((r) => setMine(r.predictions)).catch(() => {}); else setMine([]); };
  useEffect(reload, [user?.id, m.info?.id, m.settled]);
  useEffect(() => setNote(""), [n.run, n.innings, n.over]);
  const send = async (bucket: Bucket) => {
    if (!user) return needLogin();
    setBusy(bucket); setNote("");
    try { await api(`/matches/${m.info!.id}/predictions`, { innings: n.innings, over: n.over, bucket }); }
    catch (e) { setNote((e as Error).message); } finally { setBusy(null); reload(); }
  };
  const past = mine.filter((p) => p.points !== null).slice(0, 5);
  return (
    <section id="predict" aria-labelledby="h-pred"><h2 id="h-pred">Predict the next over</h2>
      {m.info?.status === "completed" ? <Empty>This match is over.</Empty> : <>
        <p className="lede">Runs in over {n.over}{n.run !== s.run ? " of the next match" : n.innings !== current(s).number ? " of the next innings" : ""}. Locks at its first ball.</p>
        <div className="buckets" role="group" aria-label={`Runs in over ${n.over}`}>{BUCKETS.map(([b, label]) => <button key={b} aria-pressed={saved?.bucket === b} disabled={Boolean(saved) || busy !== null} onClick={() => send(b)}><b>{b}</b><span>{saved?.bucket === b ? "Your pick" : busy === b ? "Saving" : label}</span></button>)}</div>
        <p className="hint" role="status">{note || (saved ? `Locked in: ${saved.bucket} runs.` : "10 points for the right range, 3 for the one next to it.")}</p></>}
      {past.length > 0 && <ul className="past" aria-label="Your recent predictions">{past.map((p) => <li key={`${p.run}-${p.innings}-${p.over}`}><span>Over {p.over}: you said {p.bucket}, it went for {p.actualRuns}</span><b>+{p.points}</b></li>)}</ul>}
      <h3>Leaderboard</h3>
      {m.leaders === null ? <Skeleton n={3} /> : !m.leaders.length ? <Empty>No points yet. The first right call goes to the top.</Empty> :
        <ol className="leaders">{m.leaders.slice(0, 10).map((l) => <li key={l.userId} className={l.userId === user?.id ? "me" : ""}><span className="rank">{l.rank}</span><span className="who">{l.name}{l.userId === user?.id && " (you)"}</span><span className="sub">{l.correct} of {l.predictions} right</span><b>{l.points}</b></li>)}</ol>}
    </section>
  );
}

export function Chat({ m, user, needLogin }: { m: Match; user: User | null; needLogin: () => void }) {
  const [text, setText] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const box = useRef<HTMLOListElement>(null); const stick = useRef(true);
  useEffect(() => { const b = box.current; if (b && stick.current) b.scrollTop = b.scrollHeight; }, [m.chat?.length]);
  const send = async (e: FormEvent) => {
    e.preventDefault(); if (!user) return needLogin(); if (!text.trim() || busy) return;
    setBusy(true); setErr("");
    try { await api(`/matches/${m.info!.id}/chat`, { text }); setText(""); stick.current = true; } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <section id="chat" aria-labelledby="h-chat"><h2 id="h-chat">Fan chat</h2>
      {m.chat === null ? <Skeleton n={4} /> : !m.chat.length ? <Empty>No messages yet. Say hello.</Empty> :
        <ol className="chatlog" ref={box} tabIndex={0} aria-label="Messages" onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60; }}>
          {m.chat.map((c) => <li key={c.id} className={c.userId === user?.id ? "me" : ""}><b>{c.name}</b><time dateTime={c.createdAt}>{new Date(c.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time><p>{c.text}</p></li>)}</ol>}
      <form className="row" onSubmit={send}><label className="sr" htmlFor="chat-in">Message</label><input id="chat-in" value={text} maxLength={280} autoComplete="off" placeholder={user ? "Message" : "Log in to chat"} onChange={(e) => setText(e.target.value)} /><button disabled={busy}>{user ? "Send" : "Log in"}</button></form>
      <p className="hint err" role="alert">{err}</p>
    </section>
  );
}

const EXAMPLES = ["Who is the top scorer?", "How many sixes?", "What happened in the last over?", "Best bowler?"];
const Recogniser: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export function Ask({ m }: { m: Match }) {
  const [q, setQ] = useState(""); const [log, setLog] = useState<{ q: string; a: string; bad?: boolean }[]>([]); const [busy, setBusy] = useState(false); const [listening, setListening] = useState(false); const [note, setNote] = useState("");
  const rec = useRef<any>(null);
  const send = async (question: string, aloud = false) => {
    if (!question.trim() || busy) return; setBusy(true); setNote(""); setQ("");
    try {
      const r = await api(`/matches/${m.info!.id}/ask`, { question });
      setLog((l) => [{ q: question, a: r.answer, bad: !r.answered }, ...l].slice(0, 6));
      if (aloud && "speechSynthesis" in window) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(r.answer.replace(/(\d+)\/(\d+)/g, "$1 for $2"))); }
    } catch (e) { setNote((e as Error).message); setQ(question); } finally { setBusy(false); }
  };
  const listen = () => {
    if (listening) return rec.current?.stop();
    const r = new Recogniser(); rec.current = r; r.lang = "en-IN"; r.interimResults = true;
    r.onresult = (e: any) => { const res = e.results[e.results.length - 1]; setQ(res[0].transcript); if (res.isFinal) void send(res[0].transcript, true); };
    r.onerror = (e: any) => setNote(e.error === "not-allowed" ? "Allow the microphone to ask by voice." : "I didn't catch that. Try again.");
    r.onend = () => setListening(false); setListening(true); setNote(""); r.start();
  };
  return (
    <section id="ask" aria-labelledby="h-ask"><h2 id="h-ask">Ask the match</h2>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void send(q); }}><label className="sr" htmlFor="ask-in">Your question</label><input id="ask-in" value={q} maxLength={300} autoComplete="off" placeholder={listening ? "Listening" : "Ask about this match"} onChange={(e) => setQ(e.target.value)} />
        {Recogniser && <button type="button" className={`mic ${listening ? "on" : ""}`} aria-pressed={listening} aria-label={listening ? "Stop listening" : "Ask by voice"} onClick={listen}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg></button>}
        <button disabled={busy}>{busy ? "Asking" : "Ask"}</button></form>
      <p className="hint err" role="alert">{note}</p>
      <div aria-live="polite">{log.map((l, i) => <div key={log.length - i} className={`qa ${l.bad ? "bad" : ""}`}><p className="q">{l.q}</p><p>{l.a}</p></div>)}</div>
      {!log.length && <div className="tryit">{EXAMPLES.map((x) => <button key={x} className="quiet" onClick={() => send(x)}>{x}</button>)}</div>}
      <p className="hint">Answers are worked out from the stored balls. If the data doesn't have it, you'll be told.</p>
    </section>
  );
}
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Skeleton = ({ n }: { n: number }) => <div className="skel" role="status"><span className="sr">Loading</span>{Array.from({ length: n }, (_, i) => <i key={i} />)}</div>;
