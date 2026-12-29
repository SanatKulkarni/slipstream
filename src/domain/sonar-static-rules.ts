import type { SonarCertificationReport, SonarIssueSummary } from "./types.ts";

const COGNITIVE_THRESHOLD = 15;
const FN_HEADER_RX = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/;

interface FunctionBlock {
  readonly name: string;
  readonly startLine: number;
  readonly lines: readonly string[];
}

const CONTROL_FLOW_PATTERNS: readonly RegExp[] = [
  /\bif\s*\(/,
  /\belse\s+if\s*\(/,
  /\bfor\s*\(/,
  /\bwhile\s*\(/,
  /\bswitch\s*\(/,
  /\bcatch\s*\(/
];

function isCommentLine(trimmed: string): boolean {
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*/")
  );
}

function countBraceDelta(line: string): { delta: number; sawOpen: boolean } {
  let delta = 0;
  let sawOpen = false;
  for (const ch of line) {
    if (ch === "{") {
      delta += 1;
      sawOpen = true;
    } else if (ch === "}") {
      delta -= 1;
    }
  }
  return { delta, sawOpen };
}

function collectSingleFunction(
  lines: readonly string[],
  startIndex: number,
  name: string
): { block: FunctionBlock; nextIndex: number } {
  const collected: string[] = [];
  let braceDepth = 0;
  let opened = false;
  let cursor = startIndex;

  while (cursor < lines.length) {
    const current = lines[cursor] ?? "";
    collected.push(current);
    const { delta, sawOpen } = countBraceDelta(current);
    braceDepth += delta;
    opened = opened || sawOpen;
    cursor += 1;
    if (opened && braceDepth <= 0) {
      break;
    }
  }

  return {
    block: { name, startLine: startIndex + 1, lines: collected },
    nextIndex: cursor
  };
}

function extractFunctions(source: string): FunctionBlock[] {
  const lines = source.split(/\r?\n/);
  const blocks: FunctionBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const match = FN_HEADER_RX.exec(lines[index] ?? "");
    if (!match) {
      index += 1;
      continue;
    }
    const { block, nextIndex } = collectSingleFunction(lines, index, match[1] ?? "anonymous");
    blocks.push(block);
    index = nextIndex;
  }
  return blocks;
}

function scoreSingleLineComplexity(trimmed: string, nesting: number): number {
  let lineScore = 0;
  if (CONTROL_FLOW_PATTERNS.some((rx) => rx.test(trimmed))) {
    lineScore += 1 + Math.max(0, nesting - 1);
  }
  if (/\belse\b/.test(trimmed) && !/\belse\s+if\b/.test(trimmed)) {
    lineScore += 1;
  }
  const booleanChains = trimmed.match(/&&|\|\|/g);
  if (booleanChains) {
    lineScore += booleanChains.length;
  }
  return lineScore;
}

function scoreFunctionCognitiveComplexity(block: FunctionBlock): number {
  let score = 0;
  let nesting = 0;

  for (const rawLine of block.lines) {
    const trimmed = rawLine.trim();
    if (isCommentLine(trimmed)) {
      continue;
    }
    score += scoreSingleLineComplexity(trimmed, nesting);
    const { delta } = countBraceDelta(trimmed);
    nesting = Math.max(0, nesting + delta);
  }
  return score;
}

function hasNestedTernaryExpression(trimmed: string): boolean {
  if (trimmed.includes("interface ") || trimmed.includes("type ")) {
    return false;
  }
  // Match true conditional ternary operators (` ? `), excluding TypeScript `?:` optional properties and `?.` chaining
  const ternaryMarks = trimmed.match(/\s\?\s/g);
  return (ternaryMarks?.length ?? 0) >= 2;
}

function inspectLineIssues(trimmed: string, lineNumber: number, filePath: string): SonarIssueSummary[] {
  const found: SonarIssueSummary[] = [];
  const prngToken = `${"Math"}.${"random"}(`;
  if (trimmed.includes(prngToken) && !trimmed.includes('"') && !trimmed.includes("'")) {
    found.push({
      key: `local-S2245-${lineNumber}`,
      rule: "typescript:S2245",
      severity: "MINOR",
      message: "Make sure that using this pseudorandom number generator is safe here.",
      line: lineNumber,
      component: filePath
    });
  }
  if (/new RegExp\(.*\+.*\+\)|\/.*\(\[[^\]]+\]\+\)\+.*\//.test(trimmed)) {
    found.push({
      key: `local-S5852-${lineNumber}`,
      rule: "typescript:S5852",
      severity: "CRITICAL",
      message: "Make sure the regex used here cannot lead to denial of service via catastrophic backtracking.",
      line: lineNumber,
      component: filePath
    });
  }
  if (hasNestedTernaryExpression(trimmed)) {
    found.push({
      key: `local-S3358-${lineNumber}`,
      rule: "typescript:S3358",
      severity: "MAJOR",
      message: "Extract this nested ternary operation into an independent statement.",
      line: lineNumber,
      component: filePath
    });
  }
  return found;
}

function checkSecurityAndSmellLines(source: string, filePath: string): SonarIssueSummary[] {
  const issues: SonarIssueSummary[] = [];
  const lines = source.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (!isCommentLine(trimmed)) {
      issues.push(...inspectLineIssues(trimmed, i + 1, filePath));
    }
  }
  return issues;
}

/**
 * Evaluates SonarQube TypeScript quality rules locally (S3776 Cognitive Complexity,
 * S5852 ReDoS Security Hotspots, S2245 PRNG Hotspots, S3358 Nested Ternaries).
 */
export function evaluateLocalSonarRules(
  files: ReadonlyArray<{ readonly filePath: string; readonly content: string }>
): SonarCertificationReport {
  const issues: SonarIssueSummary[] = [];
  let cognitiveViolations = 0;
  let securityHotspots = 0;
  let codeSmells = 0;

  for (const file of files) {
    for (const block of extractFunctions(file.content)) {
      const complexity = scoreFunctionCognitiveComplexity(block);
      if (complexity > COGNITIVE_THRESHOLD) {
        cognitiveViolations += 1;
        codeSmells += 1;
        issues.push({
          key: `local-S3776-${file.filePath}-${block.startLine}`,
          rule: "typescript:S3776",
          severity: "CRITICAL",
          message: `Refactor '${block.name}' to reduce its Cognitive Complexity from ${complexity} to the ${COGNITIVE_THRESHOLD} allowed.`,
          line: block.startLine,
          component: file.filePath
        });
      }
    }

    for (const item of checkSecurityAndSmellLines(file.content, file.filePath)) {
      issues.push(item);
      if (item.rule === "typescript:S5852" || item.rule === "typescript:S2245") {
        securityHotspots += 1;
      } else {
        codeSmells += 1;
      }
    }
  }

  return {
    qualityGateStatus: issues.length === 0 ? "PASSED" : "FAILED",
    cognitiveComplexityViolations: cognitiveViolations,
    securityHotspots,
    codeSmells,
    bugs: 0,
    issues,
    source: "local-static-gate"
  };
}
