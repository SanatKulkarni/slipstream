# Tirion Build & 3-Minute Demo Video Script

## 1. Prompts for Recording Tirion Building / Extending Slipstream (0:00 – 0:45)

Open **Tirion Desktop** or `tirion` in `/path/to/slipstream`, switch to **Plan** then **Build** mode, and run:

### Prompt A — Verify Custom Skill & Add Target Route
```text
Use .tirion/skills/slipstream-optimizer/SKILL.md. Inspect src/agents/orchestrator.ts and src/adapters/tirion-worker.ts, verify all SonarQube TypeScript cognitive complexity (S3776) and security hotspot checks pass, and run npm test to confirm green checks.
```

### Prompt B — Headless CLI Demonstration (`tirion --prompt`)
```bash
tirion --prompt "Review targets/fintech-order-engine/src/order-reconciler.ts for Big-O scaling bottlenecks and nullable input bugs" --mode ask --format result-json
```

---

## 2. Shot-by-Shot 3-Minute Hackathon Demo Script (2m 45s)

1. **0:00 – 0:25 · The Hook:**
   Show `npm test` passing on `targets/fintech-order-engine` in `30ms`. Explain: *"Daytime unit tests run on 3 fake rows—missing O(n²) scale blowups and messy production payloads. And nobody trusts AI performance rewrites at 3 AM unless you can prove zero output drift."*
2. **0:25 – 0:55 · Tirion + Omega Crew Launch & Phone QR Pairing:**
   Show Tirion Desktop / CLI with `.tirion/skills/slipstream-optimizer/SKILL.md` and Vortex connected, then run `npm run shift:demo -- --keep-hud`. Scan the terminal QR code live with your phone next to the laptop.
3. **0:55 – 1:40 · Pull-the-Plug Test (Side-by-Side Laptop + Phone):**
   Watch Target 1 (`order-reconciler`) flatten from coral `O(n²)` to emerald `O(n)` (`150x+` faster) on the phone SVG chart. While Target 3 is mid-Shadow Replay `[400/1000]`, hit `Ctrl+C` or `kill -9` on the laptop!
   - Point at the phone turning Amber: **`HOST OFFLINE — CHECKPOINT LOCKED ON DISK`**.
   - Re-run `npm run shift:start -- --keep-hud` (without `--fresh`).
   - Point at the phone turning Emerald: **`CRASH RECOVERY VERIFIED — 0 STEPS REPEATED`**, picking up from the exact saved Omega superstep and batch cursor!
4. **1:40 – 2:15 · Closed-Loop Tirion × SonarQube Self-Heal:**
   Open the **Black Box** tab on the phone: highlight `cohort-retention` failing SonarQube `typescript:S3776` (Cognitive Complexity 19 > 15) on Pass 1, and Omega automatically calling `tirion --resume <session_id>` to decompose clean helpers and flip SonarQube to **PASSED**.
5. **2:15 – 2:45 · 7:00 AM Morning Briefing & Honest Rollback (AirPods Bonus):**
   Tap **7 AM Report** on your phone → hit **Play Morning Voice Briefing** for 10 seconds → swipe right to approve a certified PR card → point to the **Honest Rollbacks** card showing `Multi-Currency FX Ledger Rollup` auto-reverted after Shadow Twin caught a `1`-cent float rounding drift on payload `#714`!
