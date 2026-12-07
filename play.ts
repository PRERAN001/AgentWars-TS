import {
    CENTRE, DIRECTIONS, computeLegalMoves, coordKey, inBounds, inVisionWindow,
    move, parseCoordKey, placeBomb, runAgent, simulateMove,
    type Action, type Coord, type Direction, type EndInfo, type StartInfo, type TurnState,
} from "./client/index.js";

interface TournamentState {
    matchesPlayed: number;
    wins: number;
    draws: number;
    losses: number;
}

const tournamentState: TournamentState = { matchesPlayed: 0, wins: 0, draws: 0, losses: 0 };
const centre = coordKey(CENTRE);

interface MatchState {
    turnCount: number;
    neighbours: Map<string, string[]>;
    possible: Set<string>;
    escape: string[];
    ownBlastTurn: number;
    bombSeen: boolean;
    lastBomb: Coord | null;
    clearedMemory: Set<string>;
}

function createMatch(size: number, opponent: Coord | null): MatchState {
    const neighbours = new Map<string, string[]>();
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            const pos: Coord = [r, c];
            neighbours.set(coordKey(pos), DIRECTIONS.map(dir => simulateMove(pos, dir))
                .filter(([row, col]) => inBounds(row, col, size)).map(coordKey));
        }
    }
    return { neighbours, possible: new Set(opponent ? [coordKey(opponent)] : neighbours.keys()), turnCount: 0,
        escape: [], ownBlastTurn: 0, bombSeen: false, lastBomb: null, clearedMemory: new Set() };
}

function setupMatch(start: StartInfo): MatchState {
    return createMatch(start.size, start.oppStart);
}

function distance(a: Coord, b: Coord): number {
    return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}

// The client refreshes trails inside vision. A public blast or centre pickup
// can also invalidate an old observation while the square is out of sight.
function rememberedTrails(state: TurnState, match: MatchState): Set<string> {
    if (match.lastBomb && !state.placed) {
        const key = coordKey(match.lastBomb);
        for (const tile of [key, ...match.neighbours.get(key)!]) match.clearedMemory.add(tile);
    }
    match.lastBomb = state.placed?.pos ?? null;
    if (state.pickup) match.clearedMemory.add(centre);
    for (const tile of match.clearedMemory) {
        if (inVisionWindow(state.pos, parseCoordKey(tile))) match.clearedMemory.delete(tile);
    }
    return new Set(state.knownTrails.map(coordKey).filter(tile => !match.clearedMemory.has(tile)));
}

function trackOpponent(state: TurnState, match: MatchState, walls: Set<string>) {
    if (state.opp) {
        match.possible = new Set([coordKey(state.opp)]);
    } else {
        // A collision or bomb placement can leave the opponent on its previous square.
        for (let t = Math.max(1, match.turnCount); t < state.t; t++) {
            const expanded = new Set(match.possible);
            for (const square of match.possible) {
                for (const next of match.neighbours.get(square)!) {
                    if (!walls.has(next)) expanded.add(next);
                }
            }
            match.possible = expanded;
        }
        for (const square of match.possible) {
            if (walls.has(square) || inVisionWindow(state.pos, parseCoordKey(square))) {
                match.possible.delete(square);
            }
        }
    }
    match.turnCount = state.t;
    const contested = new Set<string>();
    for (const square of match.possible) {
        for (const next of match.neighbours.get(square)!) contested.add(next);
    }
    return contested;
}

function reachable(start: string, blocked: Set<string>, match: MatchState): Set<string> {
    const visited = new Set([start]);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
        for (const next of match.neighbours.get(queue[i])!) {
            if (blocked.has(next) || visited.has(next)) continue;
            visited.add(next);
            queue.push(next);
        }
    }
    return visited;
}

// Each simulated departure adds a trail. Allow the first step out from the
// bomb square, then require the route to stay outside once it has escaped.
function escapeRoute(start: string, steps: number, blocked: Set<string>, zone: Set<string>,
    match: MatchState, accept: (end: string, occupied: Set<string>) => boolean): string[] | null {
    const route: string[] = [];
    const occupied = new Set(blocked);
    function search(square: string, remaining: number): boolean {
        if (!remaining) return !zone.has(square) && accept(square, occupied);
        for (const next of match.neighbours.get(square)!) {
            if (occupied.has(next) || (zone.has(next) && !zone.has(square))) continue;
            occupied.add(next);
            route.push(next);
            if (search(next, remaining - 1)) return true;
            route.pop();
            occupied.delete(next);
        }
        return false;
    }
    return search(start, steps) ? route : null;
}

function considerBomb(state: TurnState, match: MatchState, blocked: Set<string>,
    contested: Set<string>, remembered: Set<string>): Action | null {
    const here = coordKey(state.pos);
    const zone = new Set([here, ...match.neighbours.get(here)!]);
    const removable = new Set(state.visibleTrails.map(coordKey).filter(key => zone.has(key)));
    const nearOpponent = state.opp !== null && distance(state.pos, state.opp) <= 1;
    if (!nearOpponent && !removable.size) return null;

    // The opponent moves on the placement turn too. Give it optimistic
    // mobility (including unknown cells) before calling a two-turn fuse lethal.
    const oppWalls = new Set([...state.obstacles, ...state.visibleTrails].map(coordKey));
    oppWalls.add(here);
    let trapped = false;
    if (nearOpponent && state.opp) {
        const origin = coordKey(state.opp);
        let positions = new Set([origin]);
        for (let step = 0; step < 3; step++) {
            const expanded = new Set(positions);
            for (const square of positions) {
                for (const next of match.neighbours.get(square)!) {
                    if (!oppWalls.has(next)) expanded.add(next);
                }
            }
            positions = expanded;
        }
        trapped = [...positions].every(key => zone.has(key));
    }
    const countdown = trapped ? 2 : 3;
    const opened = (before: Set<string>) => {
        const after = new Set(before);
        const fixed = new Set(state.obstacles.map(coordKey));
        for (const tile of zone) {
            if (!fixed.has(tile) && (!state.opp || tile !== coordKey(state.opp))) after.delete(tile);
        }
        return after;
    };
    const afterOpponent = opened(oppWalls);
    const needsEscape = reachable(here, blocked, match).size <= 6;
    let opponentGain = 0;
    // A trapped opponent cannot use territory opened after its elimination.
    for (const origin of trapped ? [] : match.possible) {
        opponentGain = Math.max(opponentGain, reachable(origin, afterOpponent, match).size
            - reachable(origin, oppWalls, match).size);
    }

    const unsafe = new Set([...blocked, ...contested, ...remembered]);
    // Verify the whole route on visible terrain. Recheck against new observations each turn.
    for (const key of match.neighbours.keys()) {
        if (!inVisionWindow(state.pos, parseCoordKey(key))) unsafe.add(key);
    }
    const route = escapeRoute(here, countdown, unsafe, zone, match, (end, occupied) => {
        const before = new Set(blocked);
        for (const key of occupied) if (!unsafe.has(key)) before.add(key);
        const after = opened(before);
        const originalArea = reachable(end, before, match).size;
        const gain = reachable(end, after, match).size - originalArea;
        const withoutTrailClear = new Set(after);
        for (const tile of removable) withoutTrailClear.add(tile);
        const opensEscape = needsEscape && originalArea <= 6 && removable.size > 0
            && reachable(end, withoutTrailClear, match).size < originalArea + gain;
        return match.neighbours.get(end)!.some(key => !after.has(key))
            && gain >= opponentGain && (nearOpponent || opensEscape);
    });
    if (!route) return null;
    match.escape = route;
    match.ownBlastTurn = state.t + countdown;
    return placeBomb(countdown);
}

// A flood fill can count both branches of a fork even when leaving the fork
// permanently cuts off one branch. Estimate how many tiles one walk can use.
// Try both compass orders so symmetric forks do not always break the same way.
function walkLength(start: string, region: Set<string>, match: MatchState): number {
    let longest = 0;
    for (const reverse of [false, true]) {
        const free = new Set(region);
        let current = start;
        let length = 0;
        while (free.delete(current)) {
            length++;
            let best: string | undefined;
            let lowestDegree = Infinity;
            for (const next of match.neighbours.get(current)!) {
                if (!free.has(next)) continue;
                let degree = 0;
                for (const onward of match.neighbours.get(next)!) {
                    if (free.has(onward)) degree++;
                }
                // Use the narrowest continuing route first, saving open space.
                const cost = degree || 9;
                if (cost < lowestDegree || (reverse && cost === lowestDegree)) {
                    lowestDegree = cost;
                    best = next;
                }
            }
            if (!best) break;
            current = best;
        }
        longest = Math.max(longest, length);
    }
    return longest;
}

// Count the longest non-repeating walk in a small pocket. Each bit marks
// one visited square, so branches that reach the same state share a result.
function endgameLength(start: string, region: Set<string>, match: MatchState): number {
    const tiles = [...region];
    const index = new Map(tiles.map((tile, i) => [tile, i]));
    const links = tiles.map(tile => match.neighbours.get(tile)!
        .filter(next => index.has(next)).map(next => index.get(next)!));
    const memo = new Map<number, number>();
    function longest(at: number, used: number): number {
        const key = used * tiles.length + at;
        const cached = memo.get(key);
        if (cached !== undefined) return cached;
        let length = 1;
        for (const next of links[at]) {
            const bit = 1 << next;
            if (!(used & bit)) length = Math.max(length, 1 + longest(next, used | bit));
        }
        memo.set(key, length);
        return length;
    }
    const first = index.get(start)!;
    return longest(first, 1 << first);
}

function arrivalTimes(start: string, blocked: Set<string>, match: MatchState): Map<string, number> {
    const times = new Map([[start, 0]]);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
        const square = queue[i];
        const arrival = times.get(square)! + 1;
        for (const next of match.neighbours.get(square)!) {
            if (!blocked.has(next) && !times.has(next)) {
                times.set(next, arrival);
                queue.push(next);
            }
        }
    }
    return times;
}

// Count a short continuation supported by this turn's vision. Stop once a
// six-square path is found; unseen passages can still contribute to area.
function visibleRun(tile: string, available: Set<string>, match: MatchState, limit = 6): number {
    if (limit === 1) return 1;
    available.delete(tile);
    let best = 1;
    for (const next of match.neighbours.get(tile)!) {
        if (!available.has(next)) continue;
        best = Math.max(best, 1 + visibleRun(next, available, match, limit - 1));
        if (best === limit) break;
    }
    available.add(tile);
    return best;
}

// Estimate forced traps over a short sequence of simultaneous moves. Explore
// two movement styles per player so a single greedy route cannot decide safety.
function survivalMargin(first: string, origin: string, enemy: string | null,
    blocked: Set<string>, match: MatchState): number {
    function onward(pos: string, taken: Set<string>, preferOpenSpace: boolean): string | undefined {
        let best: string | undefined;
        let high = -Infinity;
        for (const tile of match.neighbours.get(pos)!) {
            if (taken.has(tile)) continue;
            let degree = 0;
            for (const next of match.neighbours.get(tile)!) if (!taken.has(next)) degree++;
            const mobility = preferOpenSpace ? degree : -degree;
            const rank = degree === 0 ? -20 : mobility;
            if (rank > high) {
                best = tile;
                high = rank;
            }
        }
        return best;
    }
    let bestMargin = -Infinity;
    for (const preferOpenSpace of [true, false]) {
        let worstMargin = Infinity;
        for (const rivalCautious of enemy ? [true, false] : [true]) {
            let us = origin;
            let them = enemy;
            const taken = new Set(blocked);
            let outcome = 0;
            for (let turn = 0; turn <= 8; turn++) {
                const ours = turn === 0 ? first : onward(us, taken, preferOpenSpace);
                const theirs = them ? onward(them, taken, rivalCautious) : undefined;
                if (!ours || (them && !theirs)) {
                    const opponentStuck = them !== null && !theirs;
                    if (ours) outcome = 9 - turn;
                    else if (!opponentStuck) outcome = turn - 9;
                    break;
                }
                taken.add(ours);
                if (theirs) taken.add(theirs);
                if (ours !== theirs) {
                    us = ours;
                    them = theirs ?? null;
                }
            }
            worstMargin = Math.min(worstMargin, outcome);
        }
        bestMargin = Math.max(bestMargin, worstMargin);
    }
    return bestMargin;
}

// Compare our move with each legal simultaneous reply. A collision burns
// the destination and leaves both players at their starting positions.
function territoryAfterReply(here: string, first: string, rival: string, blocked: Set<string>,
    match: MatchState): number {
    let worst = Infinity;
    for (const reply of match.neighbours.get(rival)!) {
        if (blocked.has(reply)) continue;
        const occupied = new Set(blocked);
        occupied.add(first);
        occupied.add(reply);
        const collision = first === reply;
        const ours = arrivalTimes(collision ? here : first, occupied, match);
        const theirs = arrivalTimes(collision ? rival : reply, occupied, match);
        let balance = 0;
        for (const [tile, time] of ours) {
            if (time < (theirs.get(tile) ?? Infinity)) balance++;
        }
        for (const [tile, time] of theirs) {
            if (time < (ours.get(tile) ?? Infinity)) balance--;
        }
        if (ours.size === 1 && theirs.size > 1) balance -= match.neighbours.size;
        if (theirs.size === 1 && ours.size > 1) balance += match.neighbours.size;
        worst = Math.min(worst, balance);
    }
    return Number.isFinite(worst) ? worst : 0;
}


// A single contested square can connect several rooms. In a depth-first
// tree, a branch with no other link above that square is lost if it closes.
function areaAfterPassageCloses(start: string, region: Set<string>, contested: Set<string>,
    match: MatchState): number {
    const discovered = new Map<string, number>();
    let smallest = region.size;
    function visit(tile: string, parent?: string): { lowest: number; size: number } {
        const order = discovered.size;
        discovered.set(tile, order);
        let lowest = order;
        let size = 1;
        let cutOff = 0;
        for (const next of match.neighbours.get(tile)!) {
            if (next === parent || !region.has(next)) continue;
            const seen = discovered.get(next);
            if (seen !== undefined) {
                lowest = Math.min(lowest, seen);
                continue;
            }
            const branch = visit(next, tile);
            size += branch.size;
            lowest = Math.min(lowest, branch.lowest);
            if (branch.lowest >= order) cutOff += branch.size;
        }
        if (parent !== undefined && cutOff > 0 && contested.has(tile)) {
            smallest = Math.min(smallest, region.size - 1 - cutOff);
        }
        return { lowest, size };
    }
    visit(start);
    return smallest;
}

function onTurn(state: TurnState, match: MatchState): Action {
    if (!match.neighbours) {
        Object.assign(match, createMatch(state.size, state.opp ?? state.oppLastSeen));
        match.turnCount = state.oppLastSeenTurn ?? state.t;
    }
    const walls = new Set(state.obstacles.map(coordKey));
    const contested = trackOpponent(state, match, walls);
    const remembered = rememberedTrails(state, match);
    const uncertainTrails = [...remembered].filter(tile => !inVisionWindow(state.pos, parseCoordKey(tile)));
    const blocked = new Set([...walls, ...remembered, coordKey(state.pos)]);
    if (state.opp) blocked.add(coordKey(state.opp));
    if (state.placed) blocked.add(coordKey(state.placed.pos));
    match.bombSeen ||= state.pickup || state.hasBomb || !!state.placed;

    const legal = state.legalMoves.filter(dir => !blocked.has(coordKey(simulateMove(state.pos, dir))));
    if (!legal.length) return move("N"); // The rules already adjudicate an immobile agent.
    if (state.hasBomb && !state.placed) {
        const action = considerBomb(state, match, blocked, contested, remembered);
        if (action) return action;
    }

    const bomb = state.placed;
    const blastTurn = bomb && (bomb.cd !== undefined ? bomb.pt + bomb.cd : match.ownBlastTurn || null);
    const zone = new Set<string>();
    if (bomb) {
        const key = coordKey(bomb.pos);
        zone.add(key);
        for (const next of match.neighbours.get(key)!) zone.add(next);
    }
    const inside = zone.has(coordKey(state.pos));
    // Last sighting is a territory estimate only. Collision checks still use
    // every plausible opponent position.
    const rival = state.opp ?? state.oppLastSeen;
    const rivalTimes = rival ? arrivalTimes(coordKey(rival), blocked, match) : new Map<string, number>();
    const choices = legal.map(dir => {
        const pos = simulateMove(state.pos, dir);
        const key = coordKey(pos);
        const inZone = zone.has(key);
        const future = new Set(blocked);
        if (blastTurn === state.t) {
            for (const trail of remembered) if (zone.has(trail)) future.delete(trail);
            if (bomb) future.delete(coordKey(bomb.pos));
            if (inside) future.delete(coordKey(state.pos));
        } else if (!inZone) {
            for (const tile of zone) future.add(tile);
        }
        const exits = computeLegalMoves(pos, walls, future, null, state.size);
        const times = arrivalTimes(key, future, match);
        const region = new Set(times.keys());
        const visibleRegion = new Set([...region].filter(tile =>
            inVisionWindow(state.pos, parseCoordKey(tile))));
        let territory = 0;
        for (const [tile, time] of times) {
            const theirs = rivalTimes.get(tile) ?? Infinity;
            if (time + 1 < theirs) territory++;
            else if (time + 1 === theirs) territory += 0.5;
        }
        const area = region.size;
        const retainedArea = bomb ? area : areaAfterPassageCloses(key, region, contested, match);
        // Use conservative area first. Beyond vision a stale trail might have
        // cleared, so give speculative extra space a smaller tie-breaking weight.
        let possibleArea = area;
        if (uncertainTrails.length) {
            const optimistic = new Set(future);
            for (const tile of uncertainTrails) {
                if (!zone.has(tile)) optimistic.delete(tile);
            }
            possibleArea = reachable(key, optimistic, match).size;
        }
        const disputed = contested.has(key);
        // If the opponent can take our only exit, a nominal continuation can
        // disappear on this very turn. A collision also burns the chosen tile.
        const secureExit = exits.length > 1 || exits.some(exit =>
            !contested.has(coordKey(simulateMove(pos, exit))));
        const survivesCollision = !disputed || (!(inside && bomb && state.t >= (blastTurn ?? bomb.pt + 2))
            && legal.some(other => other !== dir));
        const centreRisk = key === centre && exits.length < 2;
        let survivesBlast = !inZone;
        const earliestBlast = blastTurn ?? (bomb ? Math.max(state.t, bomb.pt + 2) : state.t);
        if (inZone && inside && earliestBlast > state.t) {
            future.add(key);
            survivesBlast = !!escapeRoute(key, earliestBlast - state.t, future, zone, match, () => true);
        }
        let opponentDistance = state.size;
        for (const origin of match.possible) {
            opponentDistance = Math.min(opponentDistance, distance(pos, parseCoordKey(origin)));
        }
        const survival = bomb ? 0 : 8 * survivalMargin(key, coordKey(state.pos),
            state.opp ? coordKey(state.opp) : null, blocked, match);
        const early = state.pickup || (!match.bombSeen && state.t <= 12);
        // Work along the boundary of free space to keep its interior connected.
        const isolated = !bomb && !state.hasBomb && !region.has(centre)
            && area <= 12 && match.possible.size > 0 && [...match.possible].every(enemy =>
                !region.has(enemy) && !match.neighbours.get(enemy)!.some(tile => region.has(tile)));
        const duel = state.opp && !bomb ? territoryAfterReply(coordKey(state.pos), key, coordKey(state.opp), blocked, match) : 0;
        const score = 4 * duel + area + 0.1 * (possibleArea - area) + walkLength(key, region, match)
            + survival + (bomb ? 0 : 5 * visibleRun(key, visibleRegion, match))
            + 4 * territory - exits.length + 0.2 * opponentDistance
            - (disputed ? 6 : 0)
            - (early ? distance(pos, CENTRE) : 0) + (state.pickup && key === centre ? 12 : 0);
        // Even a recent sighting can leave a remote exit marked as disputed.
        // Keep room to continue when the rival is outside current vision.
        const roomToContinue = !!bomb || retainedArea >= 8 || (!!state.opp && retainedArea === area);
        const priority = [Number(survivesBlast), Number(!inZone || inside),
            Number(exits.length > 0), Number(roomToContinue), Number(secureExit && survivesCollision),
            Number(exits.length > 1), Number(!centreRisk),
            Number(!inZone), Number(bomb && key === match.escape[0]), retainedArea, area, score];
        return { dir, key, priority, isolated, region };
    });
    // When every choice stays in a separate pocket, a forced corridor can
    // outlast a fork even if the fork has more immediate exits.
    if (choices.length > 1 && choices.every(choice => choice.isolated)) {
        for (const choice of choices) {
            choice.priority.unshift(endgameLength(choice.key, choice.region, match));
        }
    }
    choices.sort((a, b) => {
        for (let i = 0; i < a.priority.length; i++) {
            if (a.priority[i] !== b.priority[i]) return b.priority[i] - a.priority[i];
        }
        return 0;
    });
    const best = choices[0];
    if (best.key === match.escape[0]) match.escape.shift();
    else match.escape = [];
    return move(best.dir);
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
