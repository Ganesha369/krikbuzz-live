import { useEffect, useMemo, useRef, useState } from "react";
import type { Ball, Team } from "../../server/src/types.ts";
import { newMatch, applyBall, type MatchState } from "../../server/src/cricket.ts";
import { api, store } from "./api.ts";

export interface MatchInfo { id: string; title: string; venue: string; status: "upcoming" | "live" | "completed"; overs: number; teams: [Team, Team]; run: number; latestSeq: number; lastResult: string | null; viewers: number }
export interface Summary { run: number; innings: number; team: string; score: string; summary: string; highlights: string[]; source: string }
export interface ChatMsg { id: number; userId: string; name: string; text: string; createdAt: string }
export interface Leader { rank: number; userId: string; name: string; points: number; predictions: number; correct: number }
export type Link = "connecting" | "live" | "reconnecting";

/**
 * Holds the live connection. The last seq we saw is sent on every reconnect, and the server
 * replays what we missed. The scoreboard is rebuilt from balls with the server's own rules code.
 */
export function useMatch(id: string) {
  const cached = useMemo(() => store.get<{ info: MatchInfo; balls: Ball[] }>(`kb.match.${id}`), [id]);
  const [info, setInfo] = useState<MatchInfo | null>(cached?.info ?? null);
  const [balls, setBalls] = useState<Ball[]>(cached?.balls ?? []);
  const [link, setLink] = useState<Link>("connecting");
  const [error, setError] = useState("");
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [chat, setChat] = useState<ChatMsg[] | null>(null);
  const [leaders, setLeaders] = useState<Leader[] | null>(null);
  const [viewers, setViewers] = useState(0);
  const [settled, setSettled] = useState(0);
  const last = useRef(cached?.balls.at(-1)?.seq ?? 0);

  useEffect(() => {
    let ws: WebSocket | null = null; let timer = 0; let tries = 0; let done = false;
    let queue: Ball[] = []; let frame = 0;
    const flush = () => {
      frame = 0; const batch = queue; queue = [];
      if (batch.length) setBalls((old) => { const all = [...old, ...batch]; const run = all.at(-1)!.run; return all.filter((b) => b.run === run); });
    };
    const loadExtras = () => {
      api(`/matches/${id}`).then((r) => { if (done) return; setInfo(r.match); setSummaries(r.summaries); setViewers(r.match.viewers); setError(""); }).catch((e) => !done && setError(e.message));
      api(`/matches/${id}/chat`).then((r) => !done && setChat(r.messages)).catch(() => {});
      api(`/matches/${id}/leaderboard`).then((r) => !done && setLeaders(r.leaderboard)).catch(() => {});
    };
    const connect = () => {
      clearTimeout(timer);
      loadExtras();
      ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws?matchId=${encodeURIComponent(id)}&since=${last.current}`);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === "ball") { if (m.seq > last.current) { last.current = m.seq; queue.push(m); frame ||= window.setTimeout(flush, 16); } }
        else if (m.type === "ready") {
          tries = 0; setLink("live"); setViewers(m.viewers);
          if (m.latestSeq < last.current) { last.current = 0; queue = []; setBalls([]); ws?.close(); } // the server's data was reset
        }
        else if (m.type === "commentary") setBalls((old) => old.map((b) => (b.seq === m.seq ? { ...b, commentary: m.text, commentarySource: "ai" } : b)));
        else if (m.type === "chat") setChat((c) => [...(c ?? []).filter((x) => x.id !== m.message.id), m.message].slice(-100));
        else if (m.type === "leaderboard") { setLeaders(m.leaderboard); setSettled((n) => n + 1); }
        else if (m.type === "summary") setSummaries((s) => [m.summary, ...s].slice(0, 3));
        else if (m.type === "viewers") setViewers(m.viewers);
      };
      ws.onclose = () => { if (done) return; setLink("reconnecting"); timer = window.setTimeout(connect, Math.min(500 * 2 ** tries++, 8000) * (0.7 + Math.random() * 0.6)); };
    };
    const now = () => { if (!done && ws?.readyState !== WebSocket.OPEN) { tries = 0; ws?.close(); if (ws?.readyState === WebSocket.CLOSED) connect(); } };
    const drop = () => ws?.close();
    connect();
    window.addEventListener("online", now); window.addEventListener("offline", drop);
    const ping = window.setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
    return () => { done = true; clearTimeout(timer); clearTimeout(frame); clearInterval(ping); window.removeEventListener("online", now); window.removeEventListener("offline", drop); ws?.close(); };
  }, [id]);

  const state = useMemo<MatchState | null>(() => {
    if (!info) return null;
    const run = balls[0]?.run ?? info.run;
    const s = newMatch(info.teams, info.overs, run);
    try { for (const b of balls) applyBall(s, b); } catch { return null; }
    return s;
  }, [balls, info]);

  useEffect(() => { if (info && balls.length) store.set(`kb.match.${id}`, { info, balls }); }, [balls, info, id]);
  return { info, balls, state, link, error, summaries, chat, leaders, viewers, settled };
}
export type Match = ReturnType<typeof useMatch>;
