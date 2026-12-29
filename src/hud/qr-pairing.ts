import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import QRCode from "qrcode";

export interface PocketPairingInfo {
  readonly token: string;
  readonly localUrl: string;
  readonly lanUrl: string;
  readonly tunnelUrl?: string;
  readonly qrAscii: string;
  readonly tunnelProcess?: ChildProcess;
}

function detectLanIpv4(): string {
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return "127.0.0.1";
}

function trySpawnCloudflareTunnel(port: number): Promise<{ url?: string; proc?: ChildProcess }> {
  return new Promise((resolveTunnel) => {
    let settled = false;
    const proc = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${port}`], {
      stdio: ["ignore", "pipe", "pipe"]
    });

    const finish = (url?: string) => {
      if (settled) {
        return;
      }
      settled = true;
      resolveTunnel(url ? { url, proc } : {});
    };

    const inspectChunk = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text);
      if (match?.[0]) {
        finish(match[0]);
      }
    };

    proc.stdout?.on("data", inspectChunk);
    proc.stderr?.on("data", inspectChunk);
    proc.once("error", () => finish(undefined));
    setTimeout(() => finish(undefined), 5_500);
  });
}

/**
 * Generates an ephemeral pairing URL + terminal ASCII QR code for the Phone Pocket HUD.
 */
export async function createPocketPairing(options: {
  readonly port: number;
  readonly fixedToken?: string;
  readonly enableCloudflareTunnel?: boolean;
}): Promise<PocketPairingInfo> {
  const token = options.fixedToken ?? randomBytes(12).toString("hex");
  const lanIp = detectLanIpv4();
  const localUrl = `http://localhost:${options.port}/?token=${token}`;
  const lanUrl = `http://${lanIp}:${options.port}/?token=${token}`;

  let tunnelUrl: string | undefined;
  let tunnelProcess: ChildProcess | undefined;

  if (options.enableCloudflareTunnel) {
    const tunnel = await trySpawnCloudflareTunnel(options.port);
    if (tunnel.url) {
      tunnelUrl = `${tunnel.url}/?token=${token}`;
      tunnelProcess = tunnel.proc;
    }
  }

  const primaryQrTarget = tunnelUrl ?? lanUrl;
  const qrAscii = await QRCode.toString(primaryQrTarget, {
    type: "terminal",
    small: true
  });

  return {
    token,
    localUrl,
    lanUrl,
    ...(tunnelUrl ? { tunnelUrl } : {}),
    ...(tunnelProcess ? { tunnelProcess } : {}),
    qrAscii
  };
}
