import fs from "node:fs";
import { BoardMemory } from "./board.js";
import type {
  Action,
  AgentCallbacks,
  AgentConfig,
  BombCountdown,
  Direction,
  EndInfo,
  ServerMessage,
  StartInfo,
  TurnState,
} from "./types.js";
import { LocalViewer } from "./viewer.js";

/**
 * Move one tile in the given compass direction.
 *
 * Valid directions are `'N'`, `'NE'`, `'E'`, `'SE'`, `'S'`, `'SW'`, `'W'`, `'NW'`.
 * Moving leaves a permanent trail on your previous tile and cannot enter
 * obstacles, existing trails, the opponent's tile, or move out of bounds.
 * Stepping onto `[4, 4]` picks up the bomb if it is currently available.
 */
export function move(direction: Direction): Action {
  return { kind: "MOVE", dir: direction };
}

/**
 * Place a bomb on your current tile with a fuse of `2`, `3`, `4`, or `5` turns.
 *
 * Placing a bomb consumes your turn (you stay in place without leaving a trail).
 * Requires `state.hasBomb` to be `true`. When the countdown hits `0`, the bomb
 * detonates in a 3x3 blast centered on its tile, destroying trails (fixed obstacles are indestructible),
 * and any agent caught inside (hitting both agents results in a draw).
 */
export function placeBomb(countdown: BombCountdown): Action {
  return { kind: "BOMB", cd: countdown };
}

/**
 * Build an `AgentConfig` from environment variables (`SERVER_URL`, `MODE`,
 * `TEAM_NAME`, `TEAM_TOKEN`, `VIEWER_PORT`) with sensible defaults.
 */
export function loadConfigFromEnv(
  overrides: Partial<AgentConfig> = {},
): AgentConfig {
  const modeEnv = process.env.MODE;
  const viewerPortEnv = Number(process.env.VIEWER_PORT ?? "3000");

  return {
    serverUrl:
      overrides.serverUrl ?? process.env.SERVER_URL ?? "ws://localhost:8080",
    mode:
      overrides.mode ?? (modeEnv === "practice" ? "practice" : "tournament"),
    teamName: overrides.teamName ?? process.env.TEAM_NAME ?? "MyTSAgent",
    teamToken: overrides.teamToken ?? process.env.TEAM_TOKEN ?? "",
    viewerPort:
      overrides.viewerPort ??
      (Number.isFinite(viewerPortEnv) ? viewerPortEnv : 3000),
  };
}

function formatActionLabel(action: Action): string {
  return action.kind === "MOVE" ? `MOVE ${action.dir}` : `BOMB cd=${action.cd}`;
}

function normalizeWsUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/ws/agent")) {
    return trimmed;
  }
  return `${trimmed}/ws/agent`;
}

export async function runAgent<
  TMatchState = Record<string, unknown>,
  TTournamentState = Record<string, unknown>,
>(
  callbacks: AgentCallbacks<TMatchState, TTournamentState>,
  tournamentState?: TTournamentState,
  configOverrides?: Partial<AgentConfig>,
): Promise<void>;
export async function runAgent<
  TMatchState = Record<string, unknown>,
  TTournamentState = Record<string, unknown>,
>(
  config: AgentConfig,
  callbacks: AgentCallbacks<TMatchState, TTournamentState>,
  tournamentState?: TTournamentState,
): Promise<void>;
export async function runAgent<
  TMatchState = Record<string, unknown>,
  TTournamentState = Record<string, unknown>,
>(
  configOrCallbacks:
    AgentConfig | AgentCallbacks<TMatchState, TTournamentState>,
  callbacksOrState?:
    AgentCallbacks<TMatchState, TTournamentState> | TTournamentState,
  stateOrOverrides?: TTournamentState | Partial<AgentConfig>,
): Promise<void> {
  const isCallbacksFirst = "onTurn" in configOrCallbacks;
  const config: AgentConfig = isCallbacksFirst
    ? loadConfigFromEnv(stateOrOverrides as Partial<AgentConfig> | undefined)
    : configOrCallbacks;
  const callbacks: AgentCallbacks<TMatchState, TTournamentState> =
    isCallbacksFirst
      ? configOrCallbacks
      : (callbacksOrState as AgentCallbacks<TMatchState, TTournamentState>);
  const tournamentState: TTournamentState = ((isCallbacksFirst
    ? callbacksOrState
    : stateOrOverrides) ?? {}) as TTournamentState;
  const wsUrl = normalizeWsUrl(config.serverUrl);
  const teamToken = config.teamToken?.trim();
  if (!teamToken) {
    throw new Error("TEAM_TOKEN is required");
  }
  const viewerPort = config.viewerPort ?? 3000;
  const viewer = new LocalViewer(config.mode);
  const boundPort = await viewer.start(viewerPort);
  if (boundPort > 0) {
    console.log(`[viewer] http://127.0.0.1:${boundPort}/`);
  }

  let shuttingDown = false;
  let finished = false;
  let viewerHolding = false;
  let activeWs: WebSocket | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;

  let currentStart: StartInfo | null = null;
  let currentMatchState: TMatchState = {} as TMatchState;
  let lastTurnState: TurnState | null = null;
  let retriedTurn: number | null = null;
  let nextReconnectDelayMs: number | null = null;
  const board = new BoardMemory();

  const FATAL_ERROR_CODES = new Set([
    "INVALID_TEAM_TOKEN",
    "TEAM_INACTIVE",
    "SLOT_NOT_NOMINATED",
    "PRACTICE_DISABLED",
    "PRACTICE_BUDGET_EXCEEDED",
  ]);
  const RATE_LIMIT_ERROR_CODES = new Set([
    "RATE_LIMITED",
    "PRACTICE_COOLDOWN",
    "SERVER_OVERLOADED",
  ]);
  const IGNORED_TURN_ERROR_CODES = new Set([
    "ALREADY_ACTED",
    "ACTION_ALREADY_SUBMITTED",
    "WRONG_TURN",
  ]);

  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const cleanup = async (closeViewer = true) => {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      try {
        activeWs.close(1000, "client shutdown");
      } catch {
        // ignore
      }
    }
    activeWs = null;
    if (closeViewer) {
      await viewer.close();
    }
  };

  const finish = async () => {
    if (finished && !viewerHolding) return;
    finished = true;
    viewerHolding = false;
    await cleanup(true);
    resolveDone();
  };

  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[client] Received ${signal}, shutting down...`);
    viewer.addEvent("shutdown", `Received ${signal}`);
    void finish();
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const sendJson = (ws: WebSocket, payload: unknown) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const connect = () => {
    if (shuttingDown || finished) return;

    viewer.setStatus("connecting");
    console.log(`[client] Connecting to ${wsUrl}...`);

    const ws = new WebSocket(wsUrl);
    activeWs = ws;

    ws.addEventListener("open", () => {
      reconnectAttempts = 0;
      if (currentStart) {
        viewer.addEvent(
          "ws",
          `Reconnected, resuming match ${currentStart.matchId}`,
        );
        sendJson(ws, {
          op: "resume",
          matchId: currentStart.matchId,
          resumeToken: currentStart.resumeToken,
        });
      } else {
        viewer.setStatus("joining lobby");
        sendJson(ws, {
          op: "lobby_join",
          token: teamToken,
        });
      }

      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        sendJson(ws, { op: "ping" });
      }, 15_000);
      pingTimer.unref?.();
    });

    ws.addEventListener("message", (event) => {
      void (async () => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }

        switch (msg.op) {
          case "pong":
            break;

          case "waiting":
            viewer.setStatus("waiting");
            viewer.addEvent(
              "waiting",
              `Waiting in match ${msg.matchId} as seat ${msg.you}`,
            );
            break;

          case "lobby_waiting":
            viewer.setStatus(`lobby (${msg.played}/${msg.totalOpponents})`);
            viewer.addEvent(
              "lobby",
              `Tournament ${msg.tournamentId}: played=${msg.played}/${msg.totalOpponents}, queued=${msg.queued}`,
            );
            console.log(
              `[lobby] ${msg.teamName} (${msg.status}): played ${msg.played}/${msg.totalOpponents}, queued=${msg.queued}`,
            );
            break;

          case "lobby_done":
            viewer.setStatus("lobby_done");
            viewer.addEvent(
              "lobby_done",
              `Tournament complete: played=${msg.played} W=${msg.wins} D=${msg.draws} L=${msg.losses} pts=${msg.points}`,
            );
            console.log(
              `[lobby_done] played=${msg.played} wins=${msg.wins} draws=${msg.draws} losses=${msg.losses} points=${msg.points}`,
            );
            if (boundPort > 0) {
              finished = true;
              viewerHolding = true;
              await cleanup(false);
              console.log(
                `[viewer] View match replay at http://127.0.0.1:${boundPort}/ (press Ctrl+C to exit)`,
              );
            } else {
              await finish();
            }
            break;

          case "lobby_quarantined":
            viewer.setStatus("quarantined");
            viewer.addEvent("quarantined", `${msg.reason}: ${msg.msg}`);
            console.error(`[lobby_quarantined] ${msg.reason}: ${msg.msg}`);
            await finish();
            break;

          case "start": {
            const startInfo: StartInfo = {
              matchId: msg.matchId,
              resumeToken: msg.resumeToken,
              you: msg.you,
              size: msg.size,
              pos: msg.pos,
              oppStart: msg.oppStart,
              obstacles: msg.obstacles,
              turnTimeoutMs: msg.turnTimeoutMs,
              maxStrikes: msg.maxStrikes,
            };
            currentStart = startInfo;
            lastTurnState = null;
            retriedTurn = null;
            board.reset(startInfo);
            viewer.onMatchStart(startInfo);
            const profEnabled = process.env.AGENTWARS_PROFILE === "1";
            if (profEnabled) {
              (board as unknown as { __prof?: {
                setupCpuMs: number;
                endCpuMs: number;
                turnCpuMs: number[];
                turnWallMs: number[];
                heapAllocKb: number;
                peakHeapDeltaKb: number;
              } }).__prof = {
                setupCpuMs: 0,
                endCpuMs: 0,
                turnCpuMs: [],
                turnWallMs: [],
                heapAllocKb: 0,
                peakHeapDeltaKb: 0,
              };
            }
            const __prof = (board as unknown as { __prof?: {
              setupCpuMs: number;
              endCpuMs: number;
              turnCpuMs: number[];
              turnWallMs: number[];
              heapAllocKb: number;
              peakHeapDeltaKb: number;
            } }).__prof;
            const setupCpu0 = __prof ? process.cpuUsage() : null;
            const setupHeap0 = __prof ? process.memoryUsage().heapUsed : 0;
            currentMatchState = callbacks.setupMatch
              ? await callbacks.setupMatch(startInfo, tournamentState)
              : ({} as TMatchState);
            if (__prof && setupCpu0) {
              const du = process.cpuUsage(setupCpu0);
              __prof.setupCpuMs = (du.user + du.system) / 1000;
              const dh = Math.max(0, (process.memoryUsage().heapUsed - setupHeap0) / 1024);
              __prof.heapAllocKb += dh;
              __prof.peakHeapDeltaKb = Math.max(__prof.peakHeapDeltaKb, dh);
            }
            console.log(
              `[start] match=${msg.matchId} seat=${msg.you} pos=[${msg.pos.join(",")}]`,
            );
            break;
          }

          case "turn": {
            const turnState = board.updateFromTurn(msg);
            lastTurnState = turnState;
            const __prof = (board as unknown as { __prof?: {
              setupCpuMs: number;
              endCpuMs: number;
              turnCpuMs: number[];
              turnWallMs: number[];
              heapAllocKb: number;
              peakHeapDeltaKb: number;
            } }).__prof;
            const tCpu0 = __prof ? process.cpuUsage() : null;
            const tWall0 = __prof ? performance.now() : 0;
            const tHeap0 = __prof ? process.memoryUsage().heapUsed : 0;
            let action: Action;
            try {
              action = await callbacks.onTurn(
                turnState,
                currentMatchState,
                tournamentState,
              );
            } catch (err) {
              console.error("[client] Error in onTurn:", err);
              const fallback = turnState.legalMoves[0] ?? "N";
              action = move(fallback);
            }
            if (__prof && tCpu0) {
              const du = process.cpuUsage(tCpu0);
              __prof.turnCpuMs.push((du.user + du.system) / 1000);
              __prof.turnWallMs.push(performance.now() - tWall0);
              const dh = Math.max(0, (process.memoryUsage().heapUsed - tHeap0) / 1024);
              __prof.heapAllocKb += dh;
              __prof.peakHeapDeltaKb = Math.max(__prof.peakHeapDeltaKb, dh);
            }

            viewer.onTurn(turnState, formatActionLabel(action));

            if (action.kind === "MOVE") {
              sendJson(ws, { op: "act", t: msg.t, move: action.dir });
            } else {
              sendJson(ws, { op: "act", t: msg.t, act: "BOMB", cd: action.cd });
            }
            break;
          }

          case "paused":
            viewer.addEvent(
              "paused",
              `Seat ${msg.seat} paused (grace ${msg.graceMs}ms)`,
            );
            break;

          case "resumed":
            viewer.addEvent("resumed", `Seat ${msg.seat} resumed`);
            break;

          case "err": {
            viewer.addEvent("err", `${msg.code}: ${msg.msg}`);
            console.warn(`[server err] ${msg.code}: ${msg.msg}`);
            if (FATAL_ERROR_CODES.has(msg.code)) {
              console.error(`[client] Fatal server error (${msg.code}), exiting.`);
              await finish();
              break;
            }
            if (RATE_LIMIT_ERROR_CODES.has(msg.code)) {
              const waitMs = Math.max(250, msg.retryAfterMs ?? 2000);
              nextReconnectDelayMs = waitMs;
              if (!currentStart) {
                setTimeout(() => {
                  if (!shuttingDown && !finished && activeWs === ws && ws.readyState === WebSocket.OPEN && !currentStart) {
                    sendJson(ws, {
                      op: "lobby_join",
                      token: teamToken,
                    });
                  }
                }, waitMs).unref?.();
              }
              break;
            }
            if (IGNORED_TURN_ERROR_CODES.has(msg.code)) {
              break;
            }
            if (
              lastTurnState &&
              msg.t !== undefined &&
              msg.t === lastTurnState.t &&
              retriedTurn !== lastTurnState.t
            ) {
              const fallbackDir = lastTurnState.legalMoves[0];
              if (fallbackDir) {
                retriedTurn = lastTurnState.t;
                sendJson(ws, { op: "act", t: lastTurnState.t, move: fallbackDir });
                viewer.addEvent(
                  "fallback",
                  `Fallback move ${fallbackDir} sent for t=${lastTurnState.t}`,
                );
              }
            }
            break;
          }

          case "end": {
            const you = currentStart?.you ?? board.you;
            const matchId = currentStart?.matchId ?? board.matchId;
            const endInfo: EndInfo = {
              matchId,
              you,
              winner: msg.winner,
              won: msg.winner === you,
              draw: msg.winner === null,
              reason: msg.reason,
              t: msg.t,
              ...(msg.finalBoard ? { finalBoard: msg.finalBoard } : {}),
            };
            viewer.onMatchEnd(endInfo);
            console.log(
              `[end] match=${matchId} winner=${msg.winner ?? "DRAW"} reason=${msg.reason} turns=${msg.t}`,
            );

            if (callbacks.onMatchEnd) {
              const __prof = (board as unknown as { __prof?: {
                setupCpuMs: number;
                endCpuMs: number;
                turnCpuMs: number[];
                turnWallMs: number[];
                heapAllocKb: number;
                peakHeapDeltaKb: number;
              } }).__prof;
              const eCpu0 = __prof ? process.cpuUsage() : null;
              try {
                await callbacks.onMatchEnd(
                  endInfo,
                  currentMatchState,
                  tournamentState,
                );
              } catch (err) {
                console.error("[client] Error in onMatchEnd:", err);
              }
              if (__prof && eCpu0) {
                const du = process.cpuUsage(eCpu0);
                __prof.endCpuMs = (du.user + du.system) / 1000;
              }
            }

            const __profOut = (board as unknown as { __prof?: unknown }).__prof;
            if (__profOut && process.env.AGENTWARS_PROFILE_OUT) {
              fs.writeFileSync(
                process.env.AGENTWARS_PROFILE_OUT,
                JSON.stringify({
                  winner: msg.winner ?? "DRAW",
                  reason: msg.reason,
                  turns: msg.t,
                  ...(__profOut as Record<string, unknown>),
                }),
                "utf8",
              );
            }

            currentStart = null;
            lastTurnState = null;
            retriedTurn = null;
            break;
          }
        }
      })();
    });

    ws.addEventListener("error", (err) => {
      viewer.addEvent("ws_error", "WebSocket error");
      if (!shuttingDown && !finished) {
        console.warn(
          "[client] WebSocket error:",
          (err as { message?: string }).message ?? "unknown",
        );
      }
    });

    ws.addEventListener("close", () => {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (shuttingDown || finished) return;

      const delayMs = nextReconnectDelayMs ?? Math.min(5000, 500 * 2 ** reconnectAttempts);
      nextReconnectDelayMs = null;
      reconnectAttempts++;
      viewer.setStatus(`reconnecting (${delayMs}ms)`);
      viewer.addEvent("ws", `Disconnected, reconnecting in ${delayMs}ms...`);
      console.warn(
        `[client] Connection closed. Reconnecting in ${delayMs}ms...`,
      );
      reconnectTimer = setTimeout(connect, delayMs);
    });
  };

  connect();
  await donePromise;

  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
