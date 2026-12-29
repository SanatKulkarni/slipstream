---
name: slipstream-optimizer
description: Refactor empirical Big-O performance hotspots and harden runtime input contracts while preserving 100% differential output parity and passing SonarQube Cloud Cognitive Complexity (S3776) and Security Hotspot rules.
---

# Slipstream Overnight Refactor Protocol

When invoked by Omega's `pit-crew-lead` (`tirion --prompt` or `tirion --resume`), follow these non-negotiable invariants:

1. **Algorithmic Complexity Reduction First:**
   - Replace nested linear lookups (`Array.prototype.find`, `includes`, `filter` inside loops) with pre-indexed `Map` or `Set` structures (`O(n^2) -> O(n)`).
   - Replace repeated string concatenation or unbounded buffer copies inside loops with pre-allocated arrays / chunked builders.
   - Memoize overlapping DAG or recursive traversals using explicit cycle-safe `Map` caches.
   - Compile regular expressions once at module scope and ensure linear-time patterns free of catastrophic backtracking (`SonarQube S5852`).

2. **100% Differential Output Parity:**
   - Never use lossy IEEE-754 floating-point shortcuts on monetary or ledger values; preserve exact minor-unit integer arithmetic so all 1,000 Shadow Twin baseline payloads remain bit-for-bit identical.
   - Maintain deterministic sort orders, object key shapes, and return types.

3. **Defensive Runtime Edge-Case Hardening:**
   - Guard against `null` / `undefined` optional fields, empty collections, duplicate retry keys, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`) using `Object.create(null)` or `Map`.

4. **SonarQube Cloud Cleanliness:**
   - Keep every function's Cognitive Complexity (`S3776`) strictly below `12` by extracting small, pure, single-purpose helper functions.
   - Never introduce nested ternary expressions (`S3358`), unused variables, `any` types, or `Math.random()` (`S2245`).
   - Run the module test suite before finishing and summarize the algorithmic transformation concisely.
