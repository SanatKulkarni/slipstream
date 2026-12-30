import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ShiftLogEntry, ShiftLogger } from "../adapters/shift-logger.ts";
import { buildMorningBriefing } from "../agents/morning-report.ts";
import type { SlipstreamOrchestrator } from "../agents/orchestrator.ts";
import type { ShiftTelemetrySnapshot } from "../domain/types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, "public");

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

export interface BranchApprovalDecision {
  readonly targetId: string;
  readonly branchName: string;
  readonly decision: "approved" | "deferred";
  readonly decidedAt: string;
}

export interface PocketHudServerHandle {
  readonly server: Server;
  readonly port: number;
  close(): Promise<void>;
}

interface HudRouteContext {
  readonly logger: ShiftLogger;
  readonly orchestrator?: SlipstreamOrchestrator;
  readonly authToken?: string;
  readonly approvalsPath: string;
  readonly sseClients: Set<ServerResponse>;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      raw += chunk;
      if (raw.length > 65_536) {
        rejectBody(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        rejectBody(err);
      }
    });
    req.on("error", rejectBody);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(`${JSON.stringify(data)}\n`);
}

function isAuthorized(req: IncomingMessage, urlObj: URL, expectedToken?: string): boolean {
  if (!expectedToken) {
    return true;
  }
  const headerToken = req.headers["x-slipstream-token"];
  const queryToken = urlObj.searchParams.get("token");
  return headerToken === expectedToken || queryToken === expectedToken;
}

function buildIdleSnapshot(): ShiftTelemetrySnapshot {
  const now = new Date().toISOString();
  return {
    shiftId: "shift-idle",
    pid: process.pid,
    startedAt: now,
    lastHeartbeatAt: now,
    epoch: 1,
    status: "completed",
    activeAgentRole: "idle",
    currentStepLabel: "Awaiting shift start",
    recoveredFromCrash: false,
    targets: [],
    totals: {
      certifiedCount: 0,
      rolledBackCount: 0,
      edgeCrashesHardened: 0,
      sonarRepairsSucceeded: 0,
      cumulativeMonthlyUsdSaved: 0,
      totalTirionTokensSaved: 0
    }
  };
}

function resolveCurrentSnapshot(ctx: HudRouteContext): ShiftTelemetrySnapshot {
  if (ctx.orchestrator) {
    return ctx.orchestrator.snapshot();
  }
  return ctx.logger.readTelemetry() ?? buildIdleSnapshot();
}

function readApprovalsMap(approvalsPath: string): Record<string, BranchApprovalDecision> {
  if (!existsSync(approvalsPath)) {
    return {};
  }
  try {
    return JSON.parse(readFileSync(approvalsPath, "utf8")) as Record<string, BranchApprovalDecision>;
  } catch {
    return {};
  }
}

function recordApprovalDecision(
  approvalsPath: string,
  entry: BranchApprovalDecision
): Record<string, BranchApprovalDecision> {
  const updated = { ...readApprovalsMap(approvalsPath), [entry.targetId]: entry };
  mkdirSync(dirname(approvalsPath), { recursive: true });
  writeFileSync(approvalsPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  return updated;
}

function broadcastSse(clients: ReadonlySet<ServerResponse>, eventName: string, data: unknown): void {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    client.write(frame);
  }
}

function attachSseClient(ctx: HudRouteContext, req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive"
  });
  const snap = resolveCurrentSnapshot(ctx);
  res.write(
    `event: telemetry\ndata: ${JSON.stringify({
      telemetry: snap,
      briefing: buildMorningBriefing(snap)
    })}\n\n`
  );
  ctx.sseClients.add(res);
  req.on("close", () => {
    ctx.sseClients.delete(res);
  });
}

async function handleBranchApprovalPost(
  ctx: HudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await readJsonBody(req);
  const decision: BranchApprovalDecision = {
    targetId: String(body.targetId ?? ""),
    branchName: String(body.branchName ?? ""),
    decision: body.decision === "deferred" ? "deferred" : "approved",
    decidedAt: new Date().toISOString()
  };
  const approvals = recordApprovalDecision(ctx.approvalsPath, decision);
  ctx.logger.log(
    "report",
    `operator ${decision.decision} branch ${decision.branchName} from Pocket HUD`,
    decision.targetId
  );
  broadcastSse(ctx.sseClients, "approvals", approvals);
  sendJson(res, 200, { ok: true, approvals });
}

async function handleApiRoute(
  ctx: HudRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  urlObj: URL
): Promise<void> {
  if (!isAuthorized(req, urlObj, ctx.authToken)) {
    sendJson(res, 401, { error: "Unauthorized Pocket HUD token" });
    return;
  }

  const routeKey = `${req.method ?? "GET"} ${urlObj.pathname}`;
  if (routeKey === "GET /api/state") {
    const snap = resolveCurrentSnapshot(ctx);
    sendJson(res, 200, {
      telemetry: snap,
      briefing: buildMorningBriefing(snap),
      logs: ctx.logger.readRecentLogs(150),
      approvals: readApprovalsMap(ctx.approvalsPath)
    });
    return;
  }
  if (routeKey === "GET /api/events") {
    attachSseClient(ctx, req, res);
    return;
  }
  if (routeKey === "POST /api/control/pause") {
    await ctx.orchestrator?.pauseShift();
    sendJson(res, 200, { ok: true, status: "paused" });
    return;
  }
  if (routeKey === "POST /api/control/resume") {
    ctx.orchestrator?.resumeShift();
    sendJson(res, 200, { ok: true, status: "running" });
    return;
  }
  if (routeKey === "POST /api/control/approve-branch") {
    await handleBranchApprovalPost(ctx, req, res);
    return;
  }
  sendJson(res, 404, { error: "Not found" });
}

function serveStaticAsset(pathname: string, res: ServerResponse): void {
  const safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (safeRel.includes("..")) {
    sendJson(res, 400, { error: "Invalid path" });
    return;
  }
  const assetPath = join(PUBLIC_DIR, safeRel);
  if (!existsSync(assetPath)) {
    sendJson(res, 404, { error: "Asset not found" });
    return;
  }
  const mime = MIME_BY_EXT[extname(assetPath)] ?? "application/octet-stream";
  res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-cache" });
  res.end(readFileSync(assetPath));
}

/**
 * Serves the Phone-First "Pocket Shift" Mobile PWA, real-time SSE telemetry stream,
 * and authenticated Pause / Resume / 1-Tap PR Approval endpoints.
 */
export async function startPocketHudServer(options: {
  readonly logger: ShiftLogger;
  readonly orchestrator?: SlipstreamOrchestrator;
  readonly host?: string;
  readonly port?: number;
  readonly authToken?: string;
}): Promise<PocketHudServerHandle> {
  const host = options.host ?? process.env.HUD_HOST ?? "0.0.0.0";
  const requestedPort = options.port ?? Number(process.env.HUD_PORT ?? 4747);
  const ctx: HudRouteContext = {
    logger: options.logger,
    ...(options.orchestrator ? { orchestrator: options.orchestrator } : {}),
    ...(options.authToken ? { authToken: options.authToken } : {}),
    approvalsPath: join(options.logger.runsDir, "approvals.json"),
    sseClients: new Set<ServerResponse>()
  };

  const onTelemetry = (snap: ShiftTelemetrySnapshot) => {
    broadcastSse(ctx.sseClients, "telemetry", {
      telemetry: snap,
      briefing: buildMorningBriefing(snap)
    });
  };
  const onLog = (entry: ShiftLogEntry) => broadcastSse(ctx.sseClients, "log", entry);

  options.logger.bus.on("telemetry", onTelemetry);
  options.logger.bus.on("log", onLog);

  const server = createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (urlObj.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, pid: process.pid, now: new Date().toISOString() });
      return;
    }
    if (urlObj.pathname.startsWith("/api/")) {
      await handleApiRoute(ctx, req, res, urlObj);
      return;
    }
    serveStaticAsset(urlObj.pathname, res);
  });

  const actualPort = await new Promise<number>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      const addr = server.address();
      resolveListen(typeof addr === "object" && addr ? addr.port : requestedPort);
    });
  });

  return {
    server,
    port: actualPort,
    close(): Promise<void> {
      options.logger.bus.off("telemetry", onTelemetry);
      options.logger.bus.off("log", onLog);
      for (const client of ctx.sseClients) {
        client.end();
      }
      ctx.sseClients.clear();
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    }
  };
}
