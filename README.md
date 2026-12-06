# AgentWars-TS

Official TypeScript starter repository for **AgentWars** (Node 22+ native `WebSocket`, zero external runtime protocol dependencies).

> **Important:** Do **not** modify any files inside `client/`. Edit only `play.ts` (or your own modules outside `client/`).

## Prerequisites
- **Node.js 22+** (uses built-in `WebSocket`)

## Available Commands
```bash
# Install dependencies
npm install

# Type-check your code without running
npm run typecheck

# Run your agent (TEAM_TOKEN is required)
TEAM_TOKEN=<your-team-token> npm start

# Run against a specific server URL
TEAM_TOKEN=<your-team-token> SERVER_URL=ws://<host>:8080 npm start

# Profile your agent's setupMatch / onTurn / onMatchEnd CPU & memory cost
TEAM_TOKEN=<your-team-token> npm run profile -- --matches 5 --server ws://localhost:8080
```

Open the local board viewer printed in the console (default `http://127.0.0.1:3000/`).

## Configuration (Environment Variables)
| Variable | Default | Description |
| --- | --- | --- |
| `TEAM_TOKEN` | *(required)* | Secret team slot token (`Slot A` or `Slot B`). Client exits with an error if missing. |
| `SERVER_URL` | `ws://localhost:8080` | AgentWars server URL |
| `TEAM_NAME` | `MyTSAgent` | Optional local display name |
| `VIEWER_PORT` | `3000` | Local viewer port (`0` disables, auto-increments if busy) |

## Implementing Your Agent (`play.ts`)
Edit [`play.ts`](play.ts):
1. `tournamentState` — Persists across all matches in a session.
2. `setupMatch(start, tournamentState)` — Initializes per-match `matchState`.
3. `onTurn(state, matchState, tournamentState)` — Receives `TurnState` and returns `move(direction)` or `placeBomb(countdown)`.
4. `onMatchEnd(end, matchState, tournamentState)` — Updates `tournamentState` or logs match results.

### Available Helpers (`client/index.ts`)
- `move(direction)`: `'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW'`
- `placeBomb(countdown)`: `2 | 3 | 4 | 5`
- `computeLegalMoves(pos, obstacles, trails, oppPos, size?)`
- `isLegalMove(pos, dir, obstacles, trails, oppPos, size?)`
- `simulateMove(pos, dir)`
