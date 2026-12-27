# Krikbuzz Live

A live cricket match centre: scores, ball-by-ball commentary, over predictions, fan chat and "Ask the match". A built-in simulator keeps the match with id `demo` running forever, one ball every 2.5 seconds.

**Live link:** https://krikbuzz-live-todo.onrender.com/

## Test logins

| Role | Email | Password |
| --- | --- | --- |
| Fan | `fan@krikbuzz.test` | `fan-demo-2026` |
| Admin | `admin@krikbuzz.test` | `admin-demo-2026` |

These are public on purpose. The only extra thing the admin can do is speed up or start a simulated match.

## Run it

Needs Node 20 or newer. No database or keys are required locally.

```bash
npm install
cp .env.example .env
npm run build
npm start          # http://localhost:4000
```

Without `DATABASE_URL` it uses an embedded Postgres in `.data/`. Without an AI key, commentary, answers and moderation use their built-in fallbacks. For development, run `npm run dev:server` and `npm run dev:web` in two terminals.

## Test it

```bash
npm run typecheck
npm run build && npm test                             # unit, contract and client tests
npm run test:live -- https://your-app.onrender.com    # 50 clients, delivery time, reconnect replay
```

`GET /api/status` shows which database is in use and whether the AI models are answering. It never shows keys.

## Deploy (Render + Supabase)

1. Create a Supabase project in Singapore and copy the **Session pooler** connection string (port 5432).
2. In Render choose New, Blueprint, pick this repo, and fill in `DATABASE_URL` and `GEMINI_API_KEY`. `GROQ_API_KEY` is an optional backup.
3. Check that `/api/status` says `"database":"postgres"` and, after a few chat messages or questions, that `ai.ok` is above 0.

Don't deploy without `DATABASE_URL`: the embedded database uses about 760 MB of memory, more than Render's free 512 MB, and its data would be wiped on restart. With Postgres the server uses about 150 MB.

Render's free plan sleeps after 15 minutes without traffic and takes about a minute to wake. A sleeping server bowls no balls, so for an always-live link use a paid instance, or an uptime monitor calling `/api/health` every 5 minutes. After a restart the match continues from the last stored ball.

## API

| Endpoint | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup`, `POST /api/auth/login` | `{ token, user }`; send `Authorization: Bearer <token>` |
| `GET /api/matches`, `GET /api/matches/:id` | List; detail with scorecard and innings summaries |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`, every ball after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Missed balls in order, then live. Without `since`: live only |
| `POST /api/matches/:id/predictions` | `{ innings, over, bucket }`. `over` starts at 1, like the `over` field on balls. 409 if locked or repeated |
| `GET /api/matches/:id/leaderboard` | `{ leaderboard: [...] }` |
| `POST /api/matches/:id/chat` | `{ text }`. 422 if abusive, 429 after 5 in 10 seconds |
| `POST /api/matches/:id/ask` | `{ question }` returns `{ answer, answered }` |
| `POST /api/matches/:id/simulate` | Admin only. `{ balls: 1-36 }` bowls that many now |

## Feature status

| Item | Status |
| --- | --- |
| M1 Auth and roles | Done |
| M2 Live feed and scorecard | Done |
| M3 Realtime and reconnect replay | Done |
| M4 Predictions and leaderboard | Done |
| M5 Chat, rate limit, moderation | Done |
| M6 AI commentary and Ask the match | Done. Bespoke AI lines are limited by the provider's free quota; see ARCHITECTURE.md |
| M7 Mobile UI, states, accessibility basics | Done |
| G1 Two instances with Redis | Done and tested locally; the free deployment runs one instance |
| G2 AI innings summary with 3 highlights | Done |
| Bonus: wicket push, offline scorecard, voice questions | Built. Voice needs a browser with speech recognition, such as Chrome. On iPhone, push needs the app added to the home screen |

### Choices where the brief left room

- **"3 for the next one"** is read as the neighbouring bucket on either side.
- **`since=0`** means "I have nothing yet". Because `demo` never ends, it starts from the first ball of the current match, not from weeks ago.
- **Old demo balls** are trimmed after 10,000 (about 7 hours) to fit a free database.
- **Predictions** can be made for any over that hasn't started. The app offers the next one.

## AI usage log

| Where | What |
| --- | --- |
| Building | Claude (Anthropic) wrote the code, tests and docs from the problem statement. The commit authorship shows this. |
| In the app | An LLM (Gemini Flash-Lite, with Groq as backup) writes commentary and innings summaries, interprets unusual questions, and moderates chat. |

_Add your own changes and reviews here before you submit._
