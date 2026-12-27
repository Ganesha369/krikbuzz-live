import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow/400.css"; import "@fontsource/barlow/600.css";
import "@fontsource/barlow-condensed/600.css"; import "@fontsource/barlow-condensed/700.css";
import "./styles.css";
import { api, store, type User } from "./api.ts";
import { useMatch } from "./useMatch.ts";
import { Ask, Board, Chat, Empty, Feed, Predict, Scorecard, Skeleton } from "./panels.tsx";

const TABS = [["live", "Live"], ["card", "Card"], ["predict", "Predict"], ["chat", "Chat"], ["ask", "Ask"]] as const;

function AuthDialog({ open, onClose, onUser }: { open: boolean; onClose: () => void; onUser: (u: User) => void }) {
  const ref = useRef<HTMLDialogElement>(null); const [mode, setMode] = useState<"signup" | "login">("signup"); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setErr(""); ref.current?.showModal(); } else ref.current?.close(); }, [open]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setErr("");
    try { const r = await api(`/auth/${mode}`, Object.fromEntries(new FormData(e.currentTarget))); store.set("kb.session", r); onUser(r.user); onClose(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="h-auth">
      <form onSubmit={submit} key={mode}><h2 id="h-auth">{mode === "signup" ? "Create your account" : "Log in"}</h2><p className="hint">You need an account to predict and chat. Watching is open to everyone.</p>
        {mode === "signup" && <label>Name<input name="name" required maxLength={40} autoComplete="name" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={mode === "signup" ? 6 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></label>
        <p className="hint err" role="alert">{err}</p>
        <button disabled={busy}>{busy ? "One moment" : mode === "signup" ? "Create account" : "Log in"}</button>
        <button type="button" className="quiet" onClick={() => { setErr(""); setMode(mode === "signup" ? "login" : "signup"); }}>{mode === "signup" ? "I already have an account" : "Create an account instead"}</button>
        <button type="button" className="quiet" onClick={onClose}>Cancel</button></form>
    </dialog>);
}

function Alerts({ matchId }: { matchId: string }) {
  const [on, setOn] = useState(false); const [note, setNote] = useState("");
  const ok = "serviceWorker" in navigator && "PushManager" in window;
  useEffect(() => { if (ok) navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription()).then((s) => setOn(Boolean(s))).catch(() => {}); }, []);
  const toggle = async () => {
    try {
      const reg = await navigator.serviceWorker.ready; const had = await reg.pushManager.getSubscription();
      if (had) { await api("/push", { endpoint: had.endpoint }, "DELETE"); await had.unsubscribe(); setOn(false); setNote("Wicket alerts are off."); return; }
      if ((await Notification.requestPermission()) !== "granted") { setNote("Allow notifications in your browser settings to get wicket alerts."); return; }
      const { publicKey } = await api("/push/key");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      await api(`/matches/${matchId}/push`, sub.toJSON()); setOn(true); setNote("Wicket alerts are on for 2 hours.");
    } catch { setNote("Couldn't turn on alerts in this browser."); }
  };
  if (!ok) return null;
  return <><button className="bar-btn" aria-pressed={on} onClick={toggle}>{on ? "Alerts on" : "Wicket alerts"}</button>{note && <span className="toast" role="status" onAnimationEnd={() => setNote("")}>{note}</span>}</>;
}

function App() {
  const [id, setId] = useState(() => new URLSearchParams(location.search).get("match") ?? "demo");
  const [list, setList] = useState<{ id: string; title: string; status: string }[]>([]);
  const [user, setUser] = useState<User | null>(store.get<{ user: User }>("kb.session")?.user ?? null);
  const [auth, setAuth] = useState(false); const [tab, setTab] = useState<string>("live"); const [say, setSay] = useState(""); const [adminNote, setAdminNote] = useState("");
  const m = useMatch(id); const s = m.state;
  const logout = () => { store.set("kb.session", null); setUser(null); };
  useEffect(() => { api("/matches").then((r) => setList(r.matches)).catch(() => {}); if (store.get("kb.session")) api("/auth/me").then((r) => setUser(r.user)).catch((e) => { if (e.status === 401) logout(); }); }, []);
  // Screen readers hear wickets and the end of each over, not all 24 balls a minute.
  const lastBall = m.balls.at(-1);
  useEffect(() => { if (!lastBall || m.link !== "live") return; const t = `${lastBall.battingTeam} ${lastBall.score.runs} for ${lastBall.score.wickets}`; if (lastBall.wicket) setSay(`Wicket. ${lastBall.commentary} ${t}.`); else if (lastBall.legal && lastBall.ball === 6) setSay(`End of over ${lastBall.over}. ${t}.`); }, [lastBall?.seq]);
  const choose = (x: string) => { setId(x); history.replaceState(null, "", x === "demo" ? "/" : `/?match=${x}`); };
  const bowl = async () => { try { await api(`/matches/${id}/simulate`, { balls: id === "demo" ? 6 : 1 }); setAdminNote(""); } catch (e) { setAdminNote((e as Error).message); } };
  const needLogin = () => setAuth(true);
  return (
    <>
      <a className="skip" href="#main">Skip to the match</a>
      <header className="bar">
        <strong>Krikbuzz Live</strong>
        <span className={`link ${m.link}`} role="status">{m.link === "live" ? `Live, ${m.viewers} watching` : m.link === "connecting" ? "Connecting" : "Reconnecting"}</span>
        <span className="grow" />
        <Alerts matchId={id} />
        {user ? <button className="bar-btn" onClick={logout}>Log out {user.name}</button> : <button className="bar-btn" onClick={needLogin}>Log in</button>}
      </header>
      <div className="sr" aria-live="polite">{say}</div>
      {m.link === "reconnecting" && <p className="banner" role="status">Connection lost. Showing the score as of the last ball we got. Missed balls will fill in when you're back.</p>}
      <main id="main" data-tab={tab}>
        {list.length > 1 && <nav className="matches" aria-label="Matches">{list.map((x) => <button key={x.id} aria-current={x.id === id} onClick={() => choose(x.id)}>{x.title}</button>)}</nav>}
        {!s ? (m.error ? <div className="fail" role="alert"><p>{m.error}</p><button onClick={() => location.reload()}>Try again</button></div> : <Skeleton n={6} />) : <>
          {m.info!.status === "upcoming" && !m.balls.length ? <div className="board"><h1>{m.info!.title}</h1><p className="situation">Not started. An admin starts this match.</p></div> : <Board m={m} s={s} />}
          {user?.role === "admin" && m.info!.status !== "completed" && <p className="admin"><button onClick={bowl}>{id === "demo" ? "Bowl 6 balls now" : m.balls.length ? "Bowl a ball now" : "Start this match"}</button> <span role="alert">{adminNote}</span></p>}
          <div className="cols">
            <div className="col"><Feed key={id} m={m} /></div>
            <div className="col"><Predict m={m} s={s} user={user} needLogin={needLogin} />{m.balls.length ? <Scorecard s={s} /> : <section id="card"><h2>Scorecard</h2><Empty>The scorecard opens with the first ball.</Empty></section>}</div>
            <div className="col"><Ask key={id} m={m} /><Chat m={m} user={user} needLogin={needLogin} /></div>
          </div></>}
      </main>
      <nav className="tabs" aria-label="Match sections">{TABS.map(([k, t]) => <button key={k} aria-current={tab === k} onClick={() => { setTab(k); window.scrollTo({ top: 0 }); }}>{t}</button>)}</nav>
      <AuthDialog open={auth} onClose={() => setAuth(false)} onUser={setUser} />
    </>);
}
createRoot(document.getElementById("root")!).render(<App />);
if ("serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js");
