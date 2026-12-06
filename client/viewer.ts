import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentMode,
  EndInfo,
  StartInfo,
  TurnState,
  ViewerFrame,
  ViewerState,
} from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWER_HTML_PATH = path.join(__dirname, 'viewer.html');
const MAX_PORT_ATTEMPTS = 25;

export class LocalViewer {
  private server: http.Server | null = null;
  private sseClients = new Set<http.ServerResponse>();
  private htmlContent: string | null = null;
  public boundPort = 0;

  private state: ViewerState;

  constructor(mode: AgentMode) {
    this.state = {
      mode,
      status: 'initializing',
      matchId: null,
      you: null,
      size: 9,
      obstacles: [],
      oppStart: null,
      turnTimeoutMs: 5000,
      maxStrikes: 3,
      frames: [],
      endInfo: null,
      events: [],
    };
  }

  public async start(requestedPort: number = 3000): Promise<number> {
    if (!Number.isFinite(requestedPort) || requestedPort <= 0) {
      return 0;
    }

    this.htmlContent = fs.readFileSync(VIEWER_HTML_PATH, 'utf8');

    for (let offset = 0; offset < MAX_PORT_ATTEMPTS; offset++) {
      const candidate = requestedPort + offset;
      const started = await this.tryListen(candidate);
      if (started) {
        this.boundPort = candidate;
        this.addEvent('viewer', `Local viewer listening at http://127.0.0.1:${candidate}/`);
        return candidate;
      }
    }

    return 0;
  }

  private tryListen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => this.handleRequest(req, res));

      const onError = (err: NodeJS.ErrnoException) => {
        srv.removeAllListeners();
        if (err.code === 'EADDRINUSE') {
          resolve(false);
        } else {
          resolve(false);
        }
      };

      srv.once('error', onError);
      srv.listen(port, '127.0.0.1', () => {
        srv.removeListener('error', onError);
        this.server = srv;
        resolve(true);
      });
    });
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/' || urlPath === '/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(this.htmlContent ?? '<h1>Viewer unavailable</h1>');
      return;
    }

    if (urlPath === '/state') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(this.state));
      return;
    }

    if (urlPath === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(this.state)}\n\n`);
      this.sseClients.add(res);
      req.on('close', () => {
        this.sseClients.delete(res);
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }

  public setStatus(status: string): void {
    this.state.status = status;
    this.broadcast();
  }

  public addEvent(type: string, message: string): void {
    const ts = new Date().toISOString().slice(11, 19);
    this.state.events.push({ ts, type, message });
    if (this.state.events.length > 200) {
      this.state.events.shift();
    }
    this.broadcast();
  }

  public onMatchStart(start: StartInfo): void {
    this.state.status = 'running';
    this.state.matchId = start.matchId;
    this.state.you = start.you;
    this.state.size = start.size;
    this.state.obstacles = start.obstacles;
    this.state.oppStart = start.oppStart;
    this.state.turnTimeoutMs = start.turnTimeoutMs;
    this.state.maxStrikes = start.maxStrikes;
    this.state.frames = [];
    this.state.endInfo = null;
    this.addEvent('start', `Match ${start.matchId} started as seat ${start.you}`);
  }

  public onTurn(turn: TurnState, chosenAction?: string): void {
    const frame: ViewerFrame = {
      t: turn.t,
      pos: turn.pos,
      opp: turn.opp,
      oppLastSeen: turn.oppLastSeen,
      oppLastSeenTurn: turn.oppLastSeenTurn,
      visibleTrails: turn.visibleTrails,
      knownTrails: turn.knownTrails,
      pickup: turn.pickup,
      hasBomb: turn.hasBomb,
      placed: turn.placed,
      strikes: turn.strikes,
      deadlineMs: turn.deadlineMs,
      legalMoves: turn.legalMoves,
      ...(chosenAction ? { chosenAction } : {}),
    };
    this.state.frames.push(frame);
    this.broadcast();
  }

  public onMatchEnd(end: EndInfo): void {
    this.state.status = 'finished';
    this.state.endInfo = end;
    const outcome = end.won ? 'WIN' : end.draw ? 'DRAW' : 'LOSS';
    this.addEvent('end', `Match ${end.matchId} ended: ${outcome} (${end.reason}) at turn ${end.t}`);
  }

  private broadcast(): void {
    if (this.sseClients.size === 0) return;
    const payload = `data: ${JSON.stringify(this.state)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  public async close(): Promise<void> {
    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }
}
