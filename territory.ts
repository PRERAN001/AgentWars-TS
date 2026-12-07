import { simulateMove, type Coord, type Direction, type TurnState } from "./client/index.js";

export interface SearchBoard {
    size: number;
    links: number[][];
    views: (Coord | undefined)[];
    lastClear: Int32Array;
    trailSince: Int32Array;
}

export function createSearchBoard(size: number): SearchBoard {
    const links = Array.from({ length: size * size }, (_, tile) => {
        const row = Math.floor(tile / size);
        const col = tile % size;
        const result: number[] = [];
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const r = row + dr, c = col + dc;
                if ((dr || dc) && r >= 0 && c >= 0 && r < size && c < size) result.push(r * size + c);
            }
        }
        return result;
    });
    return { size, links, views: [], lastClear: new Int32Array(links.length), trailSince: new Int32Array(links.length) };
}

function index([r, c]: Coord, size: number): number {
    return r * size + c;
}

export function observe(board: SearchBoard, state: TurnState): void {
    board.views[state.t] = state.pos;
    const trails = new Set(state.visibleTrails.map(p => index(p, board.size)));
    for (let r = Math.max(0, state.pos[0] - 2); r <= Math.min(board.size - 1, state.pos[0] + 2); r++) {
        for (let c = Math.max(0, state.pos[1] - 2); c <= Math.min(board.size - 1, state.pos[1] + 2); c++) {
            const tile = r * board.size + c;
            if (trails.has(tile)) board.trailSince[tile] ||= state.t;
            else {
                board.lastClear[tile] = state.t;
                board.trailSince[tile] = 0;
            }
        }
    }
}

function generator(seed: number): () => number {
    return () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) / 4294967296;
    };
}

function flood(board: SearchBoard, start: number, occupied: Uint8Array, times: Int16Array, queue: Int16Array): number {
    times.fill(1000);
    times[start] = 0;
    queue[0] = start;
    let tail = 1;
    for (let i = 0; i < tail; i++) {
        const from = queue[i];
        for (const next of board.links[from]) {
            if (occupied[next] || times[next] !== 1000) continue;
            times[next] = times[from] + 1;
            queue[tail++] = next;
        }
    }
    return tail;
}

// With both heads visible, search two simultaneous rounds. Each of our
// choices is evaluated against the rival reply that leaves us least territory.
export function duelValues(state: TurnState, board: SearchBoard, legal: Direction[], blocked: Set<string>): Map<Direction, number> {
    const values = new Map<Direction, number>();
    if (!state.opp || state.placed || legal.length < 2) return values;
    const count = board.links.length;
    const occupied = new Uint8Array(count);
    for (let r = 0; r < board.size; r++) for (let c = 0; c < board.size; c++) {
        occupied[r * board.size + c] = Number(blocked.has(r + "," + c));
    }
    const ours = new Int16Array(count), theirs = new Int16Array(count), queue = new Int16Array(count);
    function evaluate(a: number, b: number): number {
        const freeA = board.links[a].some(n => !occupied[n]);
        const freeB = board.links[b].some(n => !occupied[n]);
        if (!freeA || !freeB) return (Number(freeA) - Number(freeB)) * (count + 1);
        flood(board, a, occupied, ours, queue);
        flood(board, b, occupied, theirs, queue);
        let territory = 0;
        for (let i = 0; i < count; i++) territory += Math.sign(theirs[i] - ours[i]);
        return territory;
    }
    function search(a: number, b: number, first: number, depth: number, cutoff: number): number {
        let worst = Infinity;
        for (const reply of board.links[b]) {
            if (occupied[reply]) continue;
            const collision = first === reply;
            const nextA = collision ? a : first, nextB = collision ? b : reply;
            occupied[first] = occupied[reply] = 1;
            let score = -Infinity;
            if (depth === 1) score = evaluate(nextA, nextB);
            else {
                for (const next of board.links[nextA]) {
                    if (occupied[next]) continue;
                    score = Math.max(score, search(nextA, nextB, next, depth - 1, score));
                    if (score >= worst) break;
                }
                if (score === -Infinity) score = evaluate(nextA, nextB);
            }
            occupied[first] = occupied[reply] = 0;
            worst = Math.min(worst, score);
            if (worst <= cutoff) break;
        }
        return worst === Infinity ? count + 1 : worst;
    }
    const a = index(state.pos, board.size), b = index(state.opp, board.size);
    for (const dir of legal) {
        values.set(dir, search(a, b, index(simulateMove(state.pos, dir), board.size), 2, -Infinity));
    }
    return values;
}

// Sample unseen enemy moves since the last sighting. Reject paths that
// contradict our vision at the time, or leave a trail on a later clear tile.
function sampleEnemy(state: TurnState, board: SearchBoard, walls: Uint8Array, occupied: Uint8Array,
    possible: number[], random: () => number): number {
    if (state.opp) return index(state.opp, board.size);
    const last = state.oppLastSeen;
    const seenTurn = state.oppLastSeenTurn;
    if (last && seenTurn !== null && state.t - seenTurn <= 24) {
        for (let attempt = 0; attempt < 8; attempt++) {
            const path = [index(last, board.size)];
            for (let t = seenTurn + 1; t <= state.t; t++) {
                const head = path[path.length - 1];
                if (board.lastClear[head] >= t) break;
                const view = board.views[t];
                let pick = -1, count = 0;
                for (const tile of board.links[head]) {
                    if (walls[tile] || path.includes(tile)) continue;
                    if (board.trailSince[tile] && board.trailSince[tile] <= t) continue;
                    if (t === state.t && occupied[tile]) continue;
                    if (view && Math.abs(Math.floor(tile / board.size) - view[0]) <= 2
                        && Math.abs(tile % board.size - view[1]) <= 2) continue;
                    if (random() < 1 / ++count) pick = tile;
                }
                if (pick < 0) break;
                path.push(pick);
                if (t === state.t) {
                    for (const tile of path) occupied[tile] = 1;
                    return pick;
                }
            }
        }
    }
    return possible.length ? possible[Math.floor(random() * possible.length)] : -1;
}

export function fogTerritory(state: TurnState, board: SearchBoard, legal: Direction[],
    blocked: Set<string>, possible: Set<string>, samples: number): Map<Direction, number> {
    const result = new Map(legal.map(dir => [dir, 0]));
    if (state.opp || state.placed || legal.length < 2) return result;
    const count = board.links.length;
    const taken = new Uint8Array(count), walls = new Uint8Array(count);
    const positions: number[] = [];
    for (let tile = 0; tile < count; tile++) {
        const key = Math.floor(tile / board.size) + "," + tile % board.size;
        if (blocked.has(key)) taken[tile] = 1;
        else if (possible.has(key)) positions.push(tile);
    }
    for (const p of state.obstacles) walls[index(p, board.size)] = 1;
    const seed = 2311 + state.t * 977 + index(state.pos, board.size);
    const random = generator(seed), queue = new Int16Array(count);
    const ours = new Int16Array(count), theirs = new Int16Array(count);
    const moves = legal.map(dir => ({dir, tile: index(simulateMove(state.pos, dir), board.size)}));
    for (let i = 0; i < samples; i++) {
        const occupied = taken.slice();
        const enemy = sampleEnemy(state, board, walls, occupied, positions, random);
        if (enemy < 0) continue;
        occupied[enemy] = 1;
        for (const {dir, tile} of moves) {
            occupied[tile] = 1;
            const ownArea = flood(board, tile, occupied, ours, queue);
            flood(board, enemy, occupied, theirs, queue);
            occupied[tile] = 0;
            let margin = 0;
            for (let j = 0; j < count; j++) margin += Math.sign(theirs[j] - (ours[j] === 1000 ? 1000 : ours[j] + 1));
            result.set(dir, result.get(dir)! + (margin + Math.min(ownArea, 12)) / samples);
        }
    }
    return result;
}
