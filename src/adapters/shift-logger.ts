import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ShiftTelemetrySnapshot } from "../domain/types.ts";

export interface ShiftLogEntry {
  readonly timestampIso: string;
  readonly timeShort: string;
  readonly category:
    | "system"
    | "cartographer"
    | "profiler"
    | "tirion"
    | "shadow"
    | "sonarqube"
    | "rollback"
    | "report";
  readonly message: string;
  readonly targetId?: string;
  readonly metadata?: Record<string, unknown>;
}

function formatClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/**
 * Crash-safe dual shift logger:
 * 1. Writes human-readable `runs/night-shift.log` formatted for hackathon inspection.
 * 2. Appends structured `runs/events.jsonl` and atomically updates `runs/telemetry.json`.
 * 3. Broadcasts real-time events over an EventEmitter to connected Mobile Pocket HUD clients.
 */
export class ShiftLogger {
  readonly bus = new EventEmitter();
  readonly runsDir: string;
  readonly humanLogPath: string;
  readonly eventsJsonlPath: string;
  readonly telemetryPath: string;

  constructor(runsDir: string) {
    this.runsDir = runsDir;
    mkdirSync(this.runsDir, { recursive: true });
    this.humanLogPath = join(this.runsDir, "night-shift.log");
    this.eventsJsonlPath = join(this.runsDir, "events.jsonl");
    this.telemetryPath = join(this.runsDir, "telemetry.json");
  }

  log(
    category: ShiftLogEntry["category"],
    message: string,
    targetId?: string,
    metadata?: Record<string, unknown>
  ): ShiftLogEntry {
    const now = new Date();
    const entry: ShiftLogEntry = {
      timestampIso: now.toISOString(),
      timeShort: formatClock(now),
      category,
      message,
      ...(targetId !== undefined ? { targetId } : {}),
      ...(metadata !== undefined ? { metadata } : {})
    };

    const paddedCat = category.padEnd(12, " ");
    const humanLine = `${entry.timeShort}  ${paddedCat}  ${message}\n`;
    appendFileSync(this.humanLogPath, humanLine, "utf8");
    appendFileSync(this.eventsJsonlPath, `${JSON.stringify(entry)}\n`, "utf8");

    this.bus.emit("log", entry);
    return entry;
  }

  saveTelemetry(snapshot: ShiftTelemetrySnapshot): void {
    const tmpPath = `${this.telemetryPath}.${process.pid}.tmp`;
    mkdirSync(dirname(this.telemetryPath), { recursive: true });
    writeFileSync(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    renameSync(tmpPath, this.telemetryPath);
    this.bus.emit("telemetry", snapshot);
  }

  readTelemetry(): ShiftTelemetrySnapshot | undefined {
    if (!existsSync(this.telemetryPath)) {
      return undefined;
    }
    try {
      return JSON.parse(readFileSync(this.telemetryPath, "utf8")) as ShiftTelemetrySnapshot;
    } catch {
      return undefined;
    }
  }

  readRecentLogs(limit = 120): ShiftLogEntry[] {
    if (!existsSync(this.eventsJsonlPath)) {
      return [];
    }
    const lines = readFileSync(this.eventsJsonlPath, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    return lines
      .slice(-limit)
      .map((line) => JSON.parse(line) as ShiftLogEntry);
  }
}
