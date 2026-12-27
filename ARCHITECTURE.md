# Architecture

```mermaid
flowchart LR
  subgraph Client[Web client, installable PWA]
    UI[React UI] --- LS[(Last balls in localStorage)]
  end
  subgraph Node[Node service, 1 or more instances]
    API[REST API]
    HUB[WebSocket hub + recent balls in memory]
    ENG[Simulator engine, only on the lease holder]
    AI[AI module + guards]
  end
  UI -- HTTPS --> API
  UI <-- "ws ?since=seq" --> HUB
  ENG -- "1. one transaction" --> DB[(Postgres)]
  ENG -- "2. publish" --> BUS{{Redis pub/sub, or in-process}}
  BUS --> HUB
  API --> DB
  HUB -- "fill gaps" --> DB
  ENG -. "3. afterwards" .-> AI
  API --> AI
  AI --> LLM[Gemini, then Groq]
```

One service holds everything because WebSockets and the simulator need a process that stays up.

| Path | Job |
| --- | --- |
| `server/src/cricket.ts` | The rules of the game as a pure fold over balls. Used by the server **and** the client |
| `server/src/simulator.ts` | Picks the next delivery from match state |
| `server/src/engine.ts` | Bowls on a timer, elects a leader, runs AI jobs after each ball |
| `server/src/store.ts` | The two transactions that matter: commit a ball, save a prediction |
| `server/src/hub.ts` | Sockets, replay, gap filling |
| `server/src/ai/` | LLM client, commentary, ask, moderation, summary, guard |
| `web/src/useMatch.ts` | Client connection, reconnect and offline copy |

## Data model

- **matches**: teams, status, `last_seq`, and the current innings and over.
- **balls**: primary key `(match_id, seq)`. Each holds the full delivery and the score after it. `run` says which playthrough of the looping demo it belongs to; `seq` never resets.
- **predictions**: unique on `(user_id, match_id, run, innings, over_no)`.
- **users**, **chat**, **summaries**, **push_subs**, **settings**, **leases**.

The scoreboard is never stored separately. It is rebuilt from balls, so it can't drift from them, and a restarted server continues the same match.

## How a reconnecting fan gets missed balls

1. The client remembers the last `seq` it saw and reconnects with `?since=<seq>`.
2. The hub registers the socket at once, but in replay mode: live balls go into that socket's queue.
3. It sends every stored ball after `seq` from memory, or from Postgres if the fan was away for long.
4. It then sends the queue and switches to live. Each socket's last sent `seq` drops duplicates.

Registering first and loading second closes the gap where a ball could slip between "read history" and "go live". Balls are stored **before** they are sent, so anything one fan saw can be replayed to another.

## Predictions

- **Locking:** saving a prediction takes a shared row lock on the match, and storing a ball updates that row. A prediction is therefore entirely before or entirely after the first ball of an over.
- **No doubles:** a database unique constraint, so parallel requests can't get past it.
- **Scoring:** happens in the same transaction as the ball that ends the over. If an innings ends early, predictions for overs that will never happen are removed.

## How the AI is stopped from inventing stats

**Ask the match: the model never writes a number.** A question becomes one of about 25 fixed queries. Code runs the query on stored balls and writes the sentence.

1. Topics that ball data can't contain (careers, other matches, forecasts) are refused.
2. Plain questions are matched by rules, but only if every word is understood. "How many runs did Kohli score" has an unknown word, so it isn't mistaken for the team score.
3. Otherwise the LLM picks a query and arguments. Its choice is checked against the real list of queries, players and teams. Anything else is refused.

**Commentary** comes in three tiers, and never delays a ball:

1. Each ball ships with a line from a phrase bank. The LLM writes the bank once a day, with slots like `{batter}`. Code fills the slots.
2. While fans are watching, recent balls go to the LLM in one batch at most every 15 seconds. Better lines arrive as a separate event.
3. A line is dropped if it has a number or a name that isn't in the ball data, or if it contradicts the outcome.

A demo ball every 2.5 seconds is about 34,000 a day, far above free LLM quotas. That is why calls are batched and capped.

**Known limit:** the name check ignores the first word of a sentence, because it is always capitalised. Numbers are always checked.

**Moderation** uses a local word list first (English, Hindi and some other Indian languages), then the LLM. If the LLM is slow, the word list decides alone: chat stays up, and some subtle abuse may get through.

## Two instances (G1)

- A `leases` row with an expiry decides which instance runs the simulator. If it dies, another takes over in about 6 to 8 seconds.
- `UPDATE matches ... WHERE last_seq = seq - 1` is the real safety net: two simulators can't both write the same ball.
- Redis pub/sub can lose messages. Every instance checks for a gap in `seq` and fills it from Postgres, and followers also poll once a second.
- Chat limits are kept in Redis, so they hold across instances.

## What breaks first at 100,000 fans

1. **Fan-out from one process.** 100,000 sockets at one ball per 2.5 seconds is 40,000 sends and roughly 25 MB every second. One Node process can't do that inside a second. Fix: 10 to 20 hub instances behind a load balancer, using the Redis path that already exists.
2. **Chat, much sooner than scores.** 100 messages a second to 100,000 fans is 10 million sends a second. Fix: split chat into rooms, and send in batches or samples.
3. **Reconnect storms.** A dropped load balancer means 100,000 replays at once. Recent balls are served from memory and clients back off with random delays. Next step: serve history from a CDN, since past balls never change.
4. **The leaderboard query** adds up all predictions after every over. Fix: keep running totals in a Redis sorted set.

## Trade-offs

- **Store, then send.** Costs a few milliseconds per ball. If the database is down, the match pauses instead of showing balls that can't be replayed.
- **Plain SQL, no ORM.** The locking is easier to see and explain.
- **Token in localStorage.** Simple bearer auth as the contract asks, but readable by injected scripts. A strict content security policy and React's escaping reduce that risk.
- **Database TLS** is encrypted, but the server certificate is only verified if `DATABASE_CA_CERT` is set.
- **Push alerts** stop after 2 hours, because the demo loses a wicket about once a minute.
