import { readFileSync } from "node:fs";
import { evaluateLocalSonarRules } from "../domain/sonar-static-rules.ts";
import type { SonarCertificationReport, SonarIssueSummary } from "../domain/types.ts";

interface SonarCloudGateApiResponse {
  readonly projectStatus?: {
    readonly status?: string;
  };
}

interface SonarCloudIssuesApiResponse {
  readonly issues?: ReadonlyArray<{
    readonly key: string;
    readonly rule: string;
    readonly severity: string;
    readonly message: string;
    readonly line?: number;
    readonly component: string;
    readonly type?: string;
  }>;
}

interface SonarCloudHotspotsApiResponse {
  readonly hotspots?: ReadonlyArray<{
    readonly key: string;
    readonly securityCategory?: string;
    readonly vulnerabilityProbability?: string;
    readonly message: string;
    readonly line?: number;
    readonly component: string;
  }>;
}

/**
 * Verifies candidate code against SonarQube TypeScript rules (S3776 Cognitive Complexity,
 * S5852 ReDoS Security Hotspots, S2245 PRNG Hotspots, S3358 Nested Ternaries) AND queries
 * the live SonarQube Cloud REST API (`/api/qualitygates/project_status`, `/api/issues/search`,
 * `/api/hotspots/search`) whenever `SONAR_TOKEN` and `SONAR_PROJECT_KEY` are configured.
 */
export class SonarQubeCertifierClient {
  private readonly hostUrl: string;
  private readonly token: string | undefined;
  private readonly projectKey: string | undefined;

  constructor(options?: {
    readonly hostUrl?: string;
    readonly token?: string;
    readonly projectKey?: string;
  }) {
    this.hostUrl = (options?.hostUrl ?? process.env.SONAR_HOST_URL ?? "https://sonarcloud.io").replace(
      /\/+$/,
      ""
    );
    this.token = options?.token ?? process.env.SONAR_TOKEN;
    this.projectKey = options?.projectKey ?? process.env.SONAR_PROJECT_KEY;
  }

  private async fetchSonarJson<T>(endpointPath: string): Promise<T | undefined> {
    if (!this.token || !this.projectKey) {
      return undefined;
    }
    const authHeader = `Basic ${Buffer.from(`${this.token}:`).toString("base64")}`;
    try {
      const response = await fetch(`${this.hostUrl}${endpointPath}`, {
        headers: {
          Authorization: authHeader,
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(8_000)
      });
      if (!response.ok) {
        return undefined;
      }
      return (await response.json()) as T;
    } catch {
      return undefined;
    }
  }

  async certifyCandidateFiles(
    files: ReadonlyArray<{ readonly relativePath: string; readonly absolutePath: string }>,
    branchName?: string
  ): Promise<SonarCertificationReport> {
    const loadedFiles = files.map((f) => ({
      filePath: f.relativePath,
      content: readFileSync(f.absolutePath, "utf8")
    }));
    const localReport = evaluateLocalSonarRules(loadedFiles);

    // If local static gate already found a SonarQube rule violation on the candidate diff,
    // fail fast so Omega immediately feeds the exact violation back into `tirion --resume`.
    if (localReport.qualityGateStatus === "FAILED" || !this.token || !this.projectKey) {
      return localReport;
    }

    const branchParam = branchName ? `&branch=${encodeURIComponent(branchName)}` : "";
    const [gateRes, issuesRes, hotspotsRes] = await Promise.all([
      this.fetchSonarJson<SonarCloudGateApiResponse>(
        `/api/qualitygates/project_status?projectKey=${encodeURIComponent(this.projectKey)}${branchParam}`
      ),
      this.fetchSonarJson<SonarCloudIssuesApiResponse>(
        `/api/issues/search?componentKeys=${encodeURIComponent(this.projectKey)}&resolved=false&ps=25${branchParam}`
      ),
      this.fetchSonarJson<SonarCloudHotspotsApiResponse>(
        `/api/hotspots/search?projectKey=${encodeURIComponent(this.projectKey)}&status=TO_REVIEW&ps=25${branchParam}`
      )
    ]);

    if (!gateRes?.projectStatus) {
      return localReport;
    }

    const remoteIssues: SonarIssueSummary[] = (issuesRes?.issues ?? []).map((iss) => ({
      key: iss.key,
      rule: iss.rule,
      severity: iss.severity,
      message: iss.message,
      ...(iss.line !== undefined ? { line: iss.line } : {}),
      component: iss.component
    }));

    const cognitiveCount = remoteIssues.filter((i) => i.rule.endsWith("S3776")).length;
    const hotspotCount = hotspotsRes?.hotspots?.length ?? 0;
    const bugCount = (issuesRes?.issues ?? []).filter((i) => i.type === "BUG").length;
    const gatePassed = gateRes.projectStatus.status === "OK" && cognitiveCount === 0 && bugCount === 0;

    return {
      qualityGateStatus: gatePassed ? "PASSED" : "FAILED",
      cognitiveComplexityViolations: cognitiveCount,
      securityHotspots: hotspotCount,
      codeSmells: remoteIssues.length,
      bugs: bugCount,
      issues: remoteIssues,
      source: "sonarcloud-api"
    };
  }
}
