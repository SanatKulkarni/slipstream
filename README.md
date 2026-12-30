# Slipstream — Overnight Big-O Wind Tunnel & Differential Shadow Twin

> **Built with Tirion · Run on Omega · Certified by SonarQube Cloud**
>
> *Unit tests check your code standing still on 3 clean fake rows. Overnight, **Slipstream** puts your repository in an autonomous Wind Tunnel—scaling workloads from `N = 10` to `5,000+` to refactor `O(n²)` bottlenecks via headless **Tirion**, replaying **1,000 mutated shadow payloads** side-by-side against `main` to mathematically prove **100% output parity**, and refusing to certify any branch until **SonarQube Cloud** passes—monitored live from a QR-paired **Phone Pocket HUD**.*

---

## Why Slipstream Exists

Every dev team trusts green unit tests at 6 PM and still gets paged at 9 AM for two silent killers unit tests never catch:
1. **Scale Blowups (`O(n²)` loops, inner-loop regex compilation, GC spread churn, unmemoized DAGs)** that take `1ms` on `N = 3` test mocks and `3,800ms` in production.
2. **Real-World Payload Drift** (nullable optional fields on webhook retries, Unicode boundaries, prototype-key collisions, currency split rounding).

Meanwhile, teams hesitate to let AI rewrite hot paths overnight for one valid reason: **"If an agent makes a function 150x faster at 3 AM, how do I know it didn't subtly corrupt an edge-case calculation?"**

Slipstream closes that trust loop by pairing an **Empirical Big-O Wind Tunnel** with a **Differential Shadow-Traffic Twin** and **SonarQube Cloud Quality Gate**.

---

## Architecture: 5-Agent Omega Society × Headless Tirion × SonarQube

Slipstream is built natively on `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` (`v1.17.0` — zero `@omega/*` packages):

1. **`cartographer` (Omega Society Member 1):** Maps target service modules & shadow traffic seeds and recalls endorsed procedural wins from `@future-agi/omega-memory` (`FileMemoryStore`).
2. **`wind-tunnel-profiler` (Omega Society Member 2):** Runs isolated V8 scaling benchmarks across geometric input sizes (`N = 30 -> 3,000+`), measuring median/P95/P99 latency & heap delta and fitting least-squares Big-O complexity curves (`O(1)` through `O(n³)`).
3. **`pit-crew-lead` (Omega Society Member 3 — Cookbook 52 `SubagentSupervisor`):** Never mutates target code directly. Spawns headless **Tirion CLI** (`tirion --prompt ... --cd <worktree> --format result-json`) inside an isolated `LocalSandbox({ inheritEnv: false })` and isolated git worktree, piping the hotspot profile over `stdin` and passing SonarQube Vortex credentials (`TIRION_VORTEX_TOKEN`, `TIRION_VORTEX_CLOUD`).
4. **`shadow-twin` (Omega Society Member 4):** Replays **1,000 deterministic & mutated shadow payloads** (seeded Mulberry32 PRNG) simultaneously against `main` and Tirion's candidate branch:
   - Requires **100.0% canonical output parity** on every valid baseline request.
   - Hardens latent crashes discovered on `main` (nullable webhook retries, prototype-key lookups).
   - Flushes intra-batch replay cursors to disk every 200 payloads so a mid-replay crash never repeats finished batches.
5. **`sonar-certifier` (Omega Society Member 5):** Verifies SonarQube TypeScript rules (`S3776` Cognitive Complexity, `S5852` ReDoS Hotspots, `S2245`, `S3358`) and queries the **SonarQube Cloud REST API**:
   - **Self-Healing `--resume` Loop:** When a fast single-pass optimization spikes Cognitive Complexity (`S3776`), Omega invokes `tirion --resume <session_id>` with the exact SonarQube issue until the code is **both fast and clean**.
   - **Honest Rollback & Quarantine:** When `fx-ledger-rollup` uses lossy IEEE-754 float division and diverges by `1` cent on split-currency shadow payload `#714`, Slipstream automatically reverts the candidate branch, quarantines the attempt in `@future-agi/omega-memory` (`memoryQuarantineVerdict`), saves `runs/repros/fx-ledger-rollup-payload-714.json`, and reports it honestly at 7:00 AM.

---

## Quickstart

### Prerequisites
- **Node.js 22.18+** (`node -v`)
- **Tirion CLI** *(optional for offline/CI test runs; auto-detected when installed with a provider key)*:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
  ```

### Setup
```bash
npm install
cp .env.example .env
```

### Run the Night Shift + Phone Pocket HUD
```bash
# Full 6+ hour unattended overnight soak with terminal QR code for your phone:
npm run shift:start -- --hours 6 --keep-hud

# Add --tunnel if cloudflared is installed to monitor over 5G away from Wi-Fi:
npm run shift:start -- --hours 6 --tunnel --keep-hud

# Fast demo-paced single epoch (great for 3-minute live recording):
npm run shift:demo -- --keep-hud
```

Scan the ASCII QR code printed in your terminal with your phone camera to open the **Pocket Shift Mobile HUD**:
- **Pit-Wall Tab:** Live 5-agent relay baton, before/after empirical Big-O SVG curves, P99 & monthly cloud compute savings, and remote **Pause / Resume**.
- **7 AM Report Tab:** 25-second **Web Speech Voice Briefing**, touch-swipeable PR approval deck, and **Honest Rollbacks**.
- **Black Box Tab:** Live filterable stream of `runs/night-shift.log`.

### Run the "Pull-the-Plug" Crash-Recovery Test
```bash
npm run shift:pull-plug
```
This launches a live shift, sends `SIGKILL` right after `cohort-retention` completes `tirion_refactor` (Step 3 of 6), restarts a fresh process against the same `runs/` directory, and proves via Omega's atomic `workflow.checkpointed` write-ahead store (`AgentWorkflowRunner.resume`) that Target 1 (`order-reconciler`) and Steps 1–3 of Target 2 (`cohort-retention`) are **never repeated**.

### Run Tests & SonarQube LCOV Coverage
```bash
npm run typecheck
npm test
npm run test:coverage
```
