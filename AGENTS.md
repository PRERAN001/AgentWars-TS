# AgentWars TypeScript Starter — AI & Participant Instructions

## Critical Rule: Do Not Modify `client/`
Participants and AI coding agents **MUST NOT** modify any files inside [`client/`](client/).
The `client/` directory contains the official WebSocket protocol runner, 9x9 fog-of-war board memory, legal-move helpers, profiler, and local browser viewer.

All custom bot logic belongs in [`play.ts`](play.ts) (or additional modules you create outside `client/`).

## Available Commands
```bash
# Install dependencies
npm install

# Type-check
npm run typecheck

# Run the agent (TEAM_TOKEN is required; server assigns opponent automatically)
TEAM_TOKEN=<your-team-token> npm start

# Profile agent-only CPU & memory across N matches
TEAM_TOKEN=<your-team-token> npm run profile -- --matches 5 --server ws://localhost:8080
```

### Environment Variables
- `TEAM_TOKEN`: **Required.** Secret team slot token (`Slot A` or `Slot B`). Used for both dev/practice and championship servers; the client refuses to start without it.
- `SERVER_URL`: WebSocket server base URL (default: `ws://localhost:8080`)
- `TEAM_NAME`: Optional local display name (default: `MyTSAgent`)
- `VIEWER_PORT`: Local HTTP viewer port (default: `3000`, auto-falls back to `3001, 3002...` if busy, `0` disables)

## API Reference (`play.ts` & `client/index.ts`)

### Hooks
- `setupMatch(start: StartInfo, tournamentState): MatchState` — Called when a match begins. Returns per-match state.
- `onTurn(state: TurnState, matchState, tournamentState): Action` — Called every turn. Must return `move(direction)` or `placeBomb(countdown)`.
- `onMatchEnd(end: EndInfo, matchState, tournamentState): void` — Called when a match finishes.

### Action Helpers
- `move(direction)` — `direction` is one of `'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW'`.
- `placeBomb(countdown)` — `countdown` is `2 | 3 | 4 | 5` (only valid when `state.hasBomb === true`).

### `TurnState` Fields
- `t`: Current turn number (`1`-indexed)
- `pos`: Your `[row, col]` on the 9x9 grid (`0..8`)
- `opp`: Opponent `[row, col]` if inside your 5x5 vision window, else `null`
- `oppLastSeen`, `oppLastSeenTurn`: Last known opponent position and turn
- `visibleTrails`: Trails currently visible in the 5x5 vision window
- `knownTrails`: Full 9x9 trail memory (automatically synced with the 5x5 window each turn so bomb-cleared trails are removed)
- `obstacles`: Static obstacle coordinates `[row, col][]`
- `pickup`: `true` if the bomb pickup is visible at `[4, 4]`
- `hasBomb`: `true` if you are currently holding a bomb
- `placed`: `{ pos, pt, cd? }` if a placed bomb is visible
- `strikes`: Your current timeout strike count
- `deadlineMs`: Turn timeout in milliseconds
- `legalMoves`: Precomputed array of legal `Direction`s from `pos`

### Board Helpers
- `computeLegalMoves(pos, obstacles, trails, oppPos, size?)`
- `isLegalMove(pos, dir, obstacles, trails, oppPos, size?)`
- `simulateMove(pos, dir)`
