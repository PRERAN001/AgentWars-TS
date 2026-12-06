import {
  BOARD_SIZE,
  DIR_DELTAS,
  DIRECTIONS,
  VISION_RADIUS,
  type Coord,
  type Direction,
  type ServerTurnMessage,
  type StartInfo,
  type TurnState,
} from './types.js';

export function coordKey([r, c]: Coord): string {
  return `${r},${c}`;
}

export function parseCoordKey(key: string): Coord {
  const [r, c] = key.split(',').map(Number);
  return [r, c];
}

function toCoordSet(coords: ReadonlySet<string> | readonly Coord[]): ReadonlySet<string> {
  if (coords instanceof Set) {
    return coords;
  }
  const set = new Set<string>();
  for (const c of coords as readonly Coord[]) {
    set.add(coordKey(c));
  }
  return set;
}

export function inBounds(r: number, c: number, size: number = BOARD_SIZE): boolean {
  return r >= 0 && r < size && c >= 0 && c < size;
}

export function inVisionWindow(
  pos: Coord,
  target: Coord,
  radius: number = VISION_RADIUS,
): boolean {
  return (
    Math.abs(pos[0] - target[0]) <= radius &&
    Math.abs(pos[1] - target[1]) <= radius
  );
}

export function simulateMove(pos: Coord, dir: Direction): Coord {
  const [dr, dc] = DIR_DELTAS[dir];
  return [pos[0] + dr, pos[1] + dc];
}

export function isLegalMove(
  pos: Coord,
  dir: Direction,
  obstacles: ReadonlySet<string> | readonly Coord[],
  trails: ReadonlySet<string> | readonly Coord[],
  oppPos: Coord | null,
  size: number = BOARD_SIZE,
): boolean {
  const [nr, nc] = simulateMove(pos, dir);
  if (!inBounds(nr, nc, size)) {
    return false;
  }
  const key = coordKey([nr, nc]);
  const obsSet = toCoordSet(obstacles);
  if (obsSet.has(key)) {
    return false;
  }
  const trailSet = toCoordSet(trails);
  if (trailSet.has(key)) {
    return false;
  }
  if (oppPos !== null && oppPos[0] === nr && oppPos[1] === nc) {
    return false;
  }
  return true;
}

export function computeLegalMoves(
  pos: Coord,
  obstacles: ReadonlySet<string> | readonly Coord[],
  trails: ReadonlySet<string> | readonly Coord[],
  oppPos: Coord | null,
  size: number = BOARD_SIZE,
): Direction[] {
  const obsSet = toCoordSet(obstacles);
  const trailSet = toCoordSet(trails);
  const legal: Direction[] = [];
  for (const dir of DIRECTIONS) {
    if (isLegalMove(pos, dir, obsSet, trailSet, oppPos, size)) {
      legal.push(dir);
    }
  }
  return legal;
}

export class BoardMemory {
  public size: number = BOARD_SIZE;
  public matchId = '';
  public you: 'A' | 'B' = 'A';
  public obstacles: Coord[] = [];
  private obstacleSet = new Set<string>();
  private trailSet = new Set<string>();
  public oppLastSeen: Coord | null = null;
  public oppLastSeenTurn: number | null = null;

  public reset(start: StartInfo): void {
    this.size = start.size;
    this.matchId = start.matchId;
    this.you = start.you;
    this.obstacles = start.obstacles.map(([r, c]) => [r, c] as Coord);
    this.obstacleSet = new Set(this.obstacles.map(coordKey));
    this.trailSet.clear();
    this.oppLastSeen = [start.oppStart[0], start.oppStart[1]];
    this.oppLastSeenTurn = 0;
  }

  public updateFromTurn(msg: ServerTurnMessage): TurnState {
    const [pr, pc] = msg.pos;

    // Sync the 5x5 fog-of-war window around pos so bomb-blasted or spawn-cleared
    // trails are removed from memory.
    for (let dr = -VISION_RADIUS; dr <= VISION_RADIUS; dr++) {
      for (let dc = -VISION_RADIUS; dc <= VISION_RADIUS; dc++) {
        const r = pr + dr;
        const c = pc + dc;
        if (inBounds(r, c, this.size)) {
          this.trailSet.delete(coordKey([r, c]));
        }
      }
    }

    for (const trail of msg.trails) {
      this.trailSet.add(coordKey(trail));
    }

    const opp: Coord | null = msg.opp ? [msg.opp[0], msg.opp[1]] : null;
    if (opp !== null) {
      this.oppLastSeen = opp;
      this.oppLastSeenTurn = msg.t;
    }

    const legalMoves = computeLegalMoves(
      msg.pos,
      this.obstacleSet,
      this.trailSet,
      opp,
      this.size,
    );

    return {
      matchId: this.matchId,
      you: this.you,
      size: this.size,
      t: msg.t,
      pos: [msg.pos[0], msg.pos[1]],
      opp,
      oppLastSeen: this.oppLastSeen ? [this.oppLastSeen[0], this.oppLastSeen[1]] : null,
      oppLastSeenTurn: this.oppLastSeenTurn,
      visibleTrails: msg.trails.map(([r, c]) => [r, c] as Coord),
      knownTrails: Array.from(this.trailSet, parseCoordKey),
      obstacles: this.obstacles,
      pickup: Boolean(msg.pickup),
      hasBomb: Boolean(msg.hasBomb),
      placed: msg.placed
        ? {
            pos: [msg.placed.pos[0], msg.placed.pos[1]],
            pt: msg.placed.pt,
            ...(msg.placed.cd !== undefined ? { cd: msg.placed.cd } : {}),
          }
        : null,
      strikes: msg.strikes,
      deadlineMs: msg.deadlineMs,
      legalMoves,
    };
  }
}
