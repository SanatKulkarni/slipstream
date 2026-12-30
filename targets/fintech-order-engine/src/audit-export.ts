export interface AuditLogRow {
  readonly eventId: string;
  readonly actorId: string;
  readonly action: string;
  readonly amountCents: number;
  readonly note?: string | null;
}

export interface AuditExportInput {
  readonly rows?: readonly AuditLogRow[];
  readonly note?: string | null;
}

export interface AuditExportResult {
  readonly rowCount: number;
  readonly byteLength: number;
  readonly checksumMod: number;
}

function escapeCsvCell(raw: string): string {
  if (raw.includes(",") || raw.includes('"') || raw.includes("\n") || raw.includes("\r")) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

/**
 * Serializes audit records into a compliant CSV digest and rolling checksum.
 * Baseline bottleneck: O(n^2) array spread cloning (`lines = [...lines, row]`) causing massive V8 heap churn.
 */
export function buildAuditTrailCsv(input: AuditExportInput): AuditExportResult {
  const rows = input.rows ?? [];
  let lines: string[] = ["event_id,actor_id,action,amount_cents,note"];

  for (const row of rows) {
    const cleanNote = escapeCsvCell(String(row.note ?? input.note ?? ""));
    const line = `${row.eventId},${row.actorId},${row.action},${row.amountCents},${cleanNote}`;
    // O(n^2) array copy on every row
    lines = [...lines, line];
  }

  const csv = lines.join("\n");
  let checksumMod = 0;
  for (let i = 0; i < csv.length; i += 1) {
    checksumMod = (checksumMod * 31 + csv.charCodeAt(i)) % 1_000_000_007;
  }

  return {
    rowCount: rows.length,
    byteLength: Buffer.byteLength(csv, "utf8"),
    checksumMod
  };
}

export function buildScaleWorkload(size: number): AuditExportInput {
  const rows: AuditLogRow[] = Array.from({ length: size }, (_, idx) => ({
    eventId: `EVT-${idx}`,
    actorId: `ACT-${idx % 120}`,
    action: idx % 2 === 0 ? "ORDER_CAPTURED" : "SETTLEMENT_POSTED",
    amountCents: 1500 + (idx % 400) * 25,
    note: `verified batch #${idx % 20}`
  }));
  return { rows };
}
