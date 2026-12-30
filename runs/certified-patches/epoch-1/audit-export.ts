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

export function buildAuditTrailCsv(input: AuditExportInput): AuditExportResult {
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const lines: string[] = ["event_id,actor_id,action,amount_cents,note"];

  for (const row of rows) {
    const cleanNote = escapeCsvCell(String(row.note ?? input.note ?? ""));
    lines.push(`${row.eventId},${row.actorId},${row.action},${row.amountCents},${cleanNote}`);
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
