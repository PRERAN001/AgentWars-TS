export const BOARD_SIZE = 9;
export const CENTRE: Coord = [4, 4];
export const VISION_RADIUS = 2;

export type Seat = 'A' | 'B';
export type Coord = [number, number];

export type Direction = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export const DIRECTIONS: readonly Direction[] = [
  'N',
  'NE',
  'E',
  'SE',
  'S',
  'SW',
  'W',
  'NW',
] as const;

export const DIR_DELTAS: Record<Direction, Coord> = {
  N: [-1, 0],
  NE: [-1, 1],
  E: [0, 1],
  SE: [1, 1],
  S: [1, 0],
  SW: [1, -1],
  W: [0, -1],
  NW: [-1, -1],
};

export type BombCountdown = 2 | 3 | 4 | 5;

export type Action =
  | { kind: 'MOVE'; dir: Direction }
  | { kind: 'BOMB'; cd: BombCountdown };

export interface PlacedBombView {
  pos: Coord;
  pt: number;
  cd?: BombCountdown;
}

export type AgentMode = 'practice' | 'tournament';

export interface StartInfo {
  matchId: string;
  resumeToken: string;
  you: Seat;
  size: number;
  pos: Coord;
  oppStart: Coord;
  obstacles: Coord[];
  turnTimeoutMs: number;
  maxStrikes: number;
}

export interface FinalBoardSnapshot {
  t: number;
  size: number;
  obstacles: Coord[];
  posA: Coord;
  posB: Coord;
  trails: Coord[];
  pickup: boolean;
  bombOwner: Seat | null;
  placed: {
    pos: Coord;
    owner: Seat;
    pt: number;
    cd: BombCountdown;
    blastTurn: number;
  } | null;
}

export interface EndInfo {
  matchId: string;
  you: Seat;
  winner: Seat | null;
  won: boolean;
  draw: boolean;
  reason: string;
  t: number;
  finalBoard?: FinalBoardSnapshot;
}

export interface TurnState {
  matchId: string;
  you: Seat;
  size: number;
  t: number;
  pos: Coord;
  opp: Coord | null;
  oppLastSeen: Coord | null;
  oppLastSeenTurn: number | null;
  visibleTrails: Coord[];
  knownTrails: Coord[];
  obstacles: Coord[];
  pickup: boolean;
  hasBomb: boolean;
  placed: PlacedBombView | null;
  strikes: number;
  deadlineMs: number;
  legalMoves: Direction[];
}

export interface AgentConfig {
  serverUrl: string;
  mode: AgentMode;
  teamName?: string;
  teamToken?: string;
  viewerPort?: number;
  seed?: number;
  turnTimeoutMs?: number;
}

export interface AgentCallbacks<
  TMatchState = Record<string, unknown>,
  TTournamentState = Record<string, unknown>,
> {
  setupMatch?: (
    start: StartInfo,
    tournamentState: TTournamentState,
  ) => TMatchState | Promise<TMatchState>;
  onTurn: (
    state: TurnState,
    matchState: TMatchState,
    tournamentState: TTournamentState,
  ) => Action | Promise<Action>;
  onMatchEnd?: (
    end: EndInfo,
    matchState: TMatchState,
    tournamentState: TTournamentState,
  ) => void | Promise<void>;
}

export interface ServerWaitingMessage {
  op: 'waiting';
  matchId: string;
  you: Seat;
}

export interface ServerStartMessage {
  op: 'start';
  matchId: string;
  resumeToken: string;
  you: Seat;
  size: number;
  pos: Coord;
  oppStart: Coord;
  obstacles: Coord[];
  turnTimeoutMs: number;
  maxStrikes: number;
}

export interface ServerTurnMessage {
  op: 'turn';
  t: number;
  pos: Coord;
  opp?: Coord;
  trails: Coord[];
  pickup?: true;
  hasBomb?: true;
  placed?: PlacedBombView;
  strikes: number;
  deadlineMs: number;
}

export interface ServerErrMessage {
  op: 'err';
  t?: number;
  code: string;
  msg: string;
  retryAfterMs?: number;
}

export interface ServerPausedMessage {
  op: 'paused';
  seat: Seat;
  graceMs: number;
}

export interface ServerResumedMessage {
  op: 'resumed';
  seat: Seat;
}

export interface ServerEndMessage {
  op: 'end';
  winner: Seat | null;
  reason: string;
  t: number;
  finalBoard?: FinalBoardSnapshot;
}

export interface ServerLobbyWaitingMessage {
  op: 'lobby_waiting';
  tournamentId: string;
  teamId: string;
  teamName: string;
  status: string;
  played: number;
  totalOpponents: number;
  queued: number;
}

export interface ServerLobbyDoneMessage {
  op: 'lobby_done';
  tournamentId: string;
  teamId: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
}

export interface ServerLobbyQuarantinedMessage {
  op: 'lobby_quarantined';
  tournamentId: string;
  teamId: string;
  matchId: string;
  reason: string;
  msg: string;
}

export interface ServerPongMessage {
  op: 'pong';
}

export type ServerMessage =
  | ServerWaitingMessage
  | ServerStartMessage
  | ServerTurnMessage
  | ServerErrMessage
  | ServerPausedMessage
  | ServerResumedMessage
  | ServerEndMessage
  | ServerLobbyWaitingMessage
  | ServerLobbyDoneMessage
  | ServerLobbyQuarantinedMessage
  | ServerPongMessage;

export interface ViewerFrame {
  t: number;
  pos: Coord;
  opp: Coord | null;
  oppLastSeen: Coord | null;
  oppLastSeenTurn: number | null;
  visibleTrails: Coord[];
  knownTrails: Coord[];
  pickup: boolean;
  hasBomb: boolean;
  placed: PlacedBombView | null;
  strikes: number;
  deadlineMs: number;
  legalMoves: Direction[];
  chosenAction?: string;
}

export interface ViewerEvent {
  ts: string;
  type: string;
  message: string;
}

export interface ViewerState {
  mode: AgentMode;
  status: string;
  matchId: string | null;
  you: Seat | null;
  size: number;
  obstacles: Coord[];
  oppStart: Coord | null;
  turnTimeoutMs: number;
  maxStrikes: number;
  frames: ViewerFrame[];
  endInfo: EndInfo | null;
  events: ViewerEvent[];
}
