import {
    move,
    placeBomb,
    runAgent,
    type Action,
    type EndInfo,
    type StartInfo,
    type TurnState,
} from "./client/index.js";

/**
 * Available Actions (returned by `onTurn`):
 *
 * 1. `move(direction)`
 *    Moves your agent 1 tile in the given compass direction:
 *    `'N'`, `'NE'`, `'E'`, `'SE'`, `'S'`, `'SW'`, `'W'`, or `'NW'`.
 *    - Leaves a permanent trail on the tile you moved from.
 *    - Cannot move out of bounds, into obstacles, into existing trails,
 *      or onto the opponent's current tile (`state.legalMoves` lists all valid directions).
 *    - Stepping onto the center tile `[4, 4]` when `state.pickup` is `true`
 *      picks up the bomb (`state.hasBomb` becomes `true`).
 *
 * 2. `placeBomb(countdown)`
 *    Places a bomb on your current tile with a fuse of `2`, `3`, `4`, or `5` turns.
 *    - Requires `state.hasBomb` to be `true` (otherwise the server rejects it).
 *    - Consumes your turn: you stay in place and do not leave a new trail.
 *    - When the countdown reaches `0`, it detonates in a 3x3 blast centered on
 *      the bomb's tile, destroying trails and obstacles and eliminating any agent
 *      caught inside (hitting both agents results in a draw).
 */

/* Persistent state shared across all matches in a session.
   Configure SERVER_URL, TEAM_NAME, TEAM_TOKEN, and VIEWER_PORT via env vars. */
interface TournamentState {
    matchesPlayed: number;
    wins: number;
    draws: number;
    losses: number;
}

interface MatchState {
    turnCount: number;
}

const tournamentState: TournamentState = {
    matchesPlayed: 0,
    wins: 0,
    draws: 0,
    losses: 0,
};

/**
 * Called once when a match starts. Return any per-match state you want to track.
 */
function setupMatch(
    _start: StartInfo,
    _tournamentState: TournamentState,
): MatchState {
    return { turnCount: 0 };
}

/**
 * Called on every turn. Return `move(direction)` or `placeBomb(countdown)`
 * before `state.deadlineMs`.
 */
function onTurn(
    state: TurnState,
    matchState: MatchState,
    _tournamentState: TournamentState,
): Action {
    matchState.turnCount += 1;

    /* Example bomb usage:
    if (state.hasBomb) {
        return placeBomb(3);
    } */
    void placeBomb;

    if (state.legalMoves.length === 0) {
        return move("N");
    }

    const randomIndex = Math.floor(Math.random() * state.legalMoves.length);
    return move(state.legalMoves[randomIndex]!);
}

/**
 * Called when a match finishes. Update `tournamentState` here to track progress.
 */
function onMatchEnd(
    end: EndInfo,
    matchState: MatchState,
    tState: TournamentState,
): void {
    tState.matchesPlayed += 1;
    if (end.won) tState.wins += 1;
    else if (end.draw) tState.draws += 1;
    else tState.losses += 1;

    console.log(
        `[summary] match=${end.matchId} turns=${matchState.turnCount} record=${tState.wins}W-${tState.draws}D-${tState.losses}L`,
    );
}

await runAgent({ setupMatch, onTurn, onMatchEnd }, tournamentState);
