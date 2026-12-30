const urlParams = new URLSearchParams(window.location.search);
const authToken = urlParams.get("token") ?? "";

const state = {
  telemetry: null,
  briefing: null,
  logs: [],
  approvals: {},
  selectedTargetId: null,
  activeView: "pitwall",
  logFilter: "all",
  deckIndex: 0,
  lastContactMs: Date.now(),
  hostOffline: false,
  speaking: false
};

function apiUrl(path) {
  if (!authToken) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}token=${encodeURIComponent(authToken)}`;
}

async function apiPost(path, body = {}) {
  const res = await fetch(apiUrl(path), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { "x-slipstream-token": authToken } : {})
    },
    body: JSON.stringify(body)
  });
  return res.json();
}

function escapeHtml(raw) {
  return String(raw ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function switchView(viewName) {
  state.activeView = viewName;
  for (const name of ["pitwall", "handover", "blackbox"]) {
    const panel = document.getElementById(`view-${name}`);
    const btn = document.getElementById(`nav-${name}`);
    if (panel) panel.hidden = name !== viewName;
    if (btn) btn.classList.toggle("is-active", name === viewName);
  }
}

function renderHeaderAndKpis() {
  const t = state.telemetry;
  if (!t) return;

  const metaEl = document.getElementById("shift-meta-line");
  if (metaEl) {
    metaEl.textContent = `${t.shiftId.toUpperCase()} · EPOCH ${t.epoch} · PID ${t.pid}`;
  }

  const chip = document.getElementById("connection-chip");
  const chipText = document.getElementById("connection-text");
  const pauseBtn = document.getElementById("btn-toggle-pause");
  const banner = document.getElementById("crash-alert-banner");
  const bannerTitle = document.getElementById("crash-alert-title");
  const bannerDetail = document.getElementById("crash-alert-detail");

  if (state.hostOffline) {
    chip.className = "status-chip is-offline";
    chipText.textContent = "OFFLINE";
    banner.hidden = false;
    banner.className = "alert-banner";
    bannerTitle.textContent = "HOST OFFLINE — CHECKPOINT LOCKED ON DISK";
    bannerDetail.textContent = `Last saved state: ${t.currentStepLabel}. Restart process to resume without repeating completed work.`;
  } else if (t.status === "paused") {
    chip.className = "status-chip is-paused";
    chipText.textContent = "PAUSED";
    pauseBtn.textContent = "Resume";
    banner.hidden = true;
  } else {
    chip.className = "status-chip";
    chipText.textContent = t.status === "completed" ? "DONE" : "LIVE";
    pauseBtn.textContent = "Pause";

    if (t.recoveredFromCrash && t.lastRecoveryMessage) {
      banner.hidden = false;
      banner.className = "alert-banner is-recovered";
      bannerTitle.textContent = "CRASH RECOVERY VERIFIED — 0 STEPS REPEATED";
      bannerDetail.textContent = t.lastRecoveryMessage;
    } else {
      banner.hidden = true;
    }
  }

  document.getElementById("kpi-certified").textContent = String(t.totals.certifiedCount);
  document.getElementById("kpi-rollbacks").textContent = `${t.totals.rolledBackCount} honest rollback${t.totals.rolledBackCount === 1 ? "" : "s"}`;
  document.getElementById("kpi-usd-saved").textContent = `$${Math.round(t.totals.cumulativeMonthlyUsdSaved)}/mo`;
  document.getElementById("kpi-crashes-fixed").textContent = `${t.totals.edgeCrashesHardened} edge crashes fixed`;
  document.getElementById("kpi-sonar-heals").textContent = String(t.totals.sonarRepairsSucceeded);
  document.getElementById("kpi-tokens-saved").textContent = `${t.totals.totalTirionTokensSaved.toLocaleString()} tok saved`;

  const hb = new Date(t.lastHeartbeatAt);
  document.getElementById("heartbeat-clock").textContent = hb.toTimeString().slice(0, 8);
}

function renderRelayAndCheckpoint() {
  const t = state.telemetry;
  if (!t) return;

  for (const node of document.querySelectorAll("#agent-relay-strip .relay-node")) {
    node.classList.toggle("is-active", node.dataset.role === t.activeAgentRole);
  }

  document.getElementById("step-status-label").textContent = t.currentStepLabel;

  let pct = 100;
  if (t.status !== "completed" && t.targets.length > 0) {
    const doneTargets = t.targets.filter(
      (r) => r.phase === "S6_CERTIFIED_PR" || r.phase === "S6_ROLLED_BACK"
    ).length;
    const activeRec = t.targets.find((r) => r.target.id === t.currentTargetId);
    const stepFrac = activeRec ? activeRec.stepNumber / activeRec.totalSteps : 0;
    pct = Math.min(98, Math.round(((doneTargets + stepFrac) / t.targets.length) * 100));
  }
  document.getElementById("step-progress-bar").style.width = `${pct}%`;
}

function buildPolylinePoints(points, maxX, maxY, width, height, padLeft, padBottom, padTop) {
  const plotW = width - padLeft - 14;
  const plotH = height - padTop - padBottom;
  return points
    .map((pt) => {
      const x = padLeft + (pt.inputSize / Math.max(1, maxX)) * plotW;
      const y = padTop + plotH - (Math.min(maxY, pt.p99Ms) / Math.max(0.01, maxY)) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function renderBigOCurve() {
  const t = state.telemetry;
  if (!t || t.targets.length === 0) return;

  if (!state.selectedTargetId || !t.targets.some((r) => r.target.id === state.selectedTargetId)) {
    const withProfile = t.targets.find((r) => r.baselineProfile);
    state.selectedTargetId = (withProfile ?? t.targets[0]).target.id;
  }

  const tabsEl = document.getElementById("curve-target-tabs");
  tabsEl.innerHTML = t.targets
    .map(
      (rec) =>
        `<button type="button" class="target-tab ${rec.target.id === state.selectedTargetId ? "is-selected" : ""}" data-tid="${escapeHtml(rec.target.id)}">${escapeHtml(rec.target.id)}</button>`
    )
    .join("");

  for (const btn of tabsEl.querySelectorAll("button[data-tid]")) {
    btn.addEventListener("click", () => {
      state.selectedTargetId = btn.dataset.tid;
      renderBigOCurve();
    });
  }

  const rec = t.targets.find((r) => r.target.id === state.selectedTargetId);
  const svg = document.getElementById("bigo-svg");
  if (!rec || !rec.baselineProfile) {
    svg.innerHTML = `<text x="180" y="85" text-anchor="middle" fill="#6b7785" font-size="12" font-family="monospace">Profiling queued in Wind Tunnel...</text>`;
    return;
  }

  const basePts = rec.baselineProfile.points;
  const candPts = rec.candidateProfile?.points ?? [];
  const maxX = Math.max(...basePts.map((p) => p.inputSize), 100);
  const maxY = Math.max(...basePts.map((p) => p.p99Ms), ...(candPts.map((p) => p.p99Ms)), 1);

  const W = 360;
  const H = 165;
  const padL = 44;
  const padB = 24;
  const padT = 14;

  const baseLine = buildPolylinePoints(basePts, maxX, maxY, W, H, padL, padB, padT);
  const candLine =
    candPts.length > 0 ? buildPolylinePoints(candPts, maxX, maxY, W, H, padL, padB, padT) : "";

  svg.innerHTML = `
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
    <line x1="${padL}" y1="${H - padB}" x2="${W - 12}" y2="${H - padB}" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
    <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" fill="#788492" font-size="11" font-family="monospace">${maxY.toFixed(1)}ms</text>
    <text x="${padL - 6}" y="${H - padB}" text-anchor="end" fill="#788492" font-size="11" font-family="monospace">0ms</text>
    <text x="${padL}" y="${H - 7}" fill="#788492" font-size="11" font-family="monospace">N=${basePts[0]?.inputSize ?? 10}</text>
    <text x="${W - 14}" y="${H - 7}" text-anchor="end" fill="#788492" font-size="11" font-family="monospace">N=${maxX}</text>
    <polyline fill="none" stroke="hsl(8, 78%, 59%)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${baseLine}" />
    ${candLine ? `<polyline fill="none" stroke="hsl(156, 72%, 46%)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${candLine}" />` : ""}
  `;

  document.getElementById("legend-base-class").textContent = `main: ${rec.baselineProfile.detectedClass}`;
  document.getElementById("legend-cand-class").textContent = rec.candidateProfile
    ? `tirion: ${rec.candidateProfile.detectedClass}`
    : rec.phase === "S6_ROLLED_BACK"
      ? "reverted"
      : "pending";
  document.getElementById("curve-speedup-tag").textContent = rec.costImpact
    ? `${rec.costImpact.speedupFactor}x faster (${rec.costImpact.baselineP99Ms}ms -> ${rec.costImpact.candidateP99Ms}ms)`
    : rec.baselineProfile.detectedClass;
  document.getElementById("legend-parity-tag").textContent = rec.shadowReport
    ? `Parity: ${rec.shadowReport.parityPct}%`
    : "Parity: queued";
}

function renderModulesList() {
  const t = state.telemetry;
  if (!t) return;
  document.getElementById("modules-count-tag").textContent = `${t.targets.length} targets`;

  const listEl = document.getElementById("module-status-list");
  listEl.innerHTML = t.targets
    .map((rec) => {
      let badgeClass = "active";
      let badgeLabel = `STEP ${rec.stepNumber}/6`;
      if (rec.phase === "S6_CERTIFIED_PR") {
        badgeClass = "certified";
        badgeLabel = `${rec.costImpact?.speedupFactor ?? 1}x · SONAR OK`;
      } else if (rec.phase === "S6_ROLLED_BACK") {
        badgeClass = "rolled-back";
        badgeLabel = "REVERTED";
      }
      return `
        <div class="module-row" data-select-target="${escapeHtml(rec.target.id)}">
          <div class="module-meta">
            <span class="module-name">${escapeHtml(rec.target.name)}</span>
            <span class="module-route">${escapeHtml(rec.target.routePath)}</span>
          </div>
          <span class="badge ${badgeClass}">${escapeHtml(badgeLabel)}</span>
        </div>
      `;
    })
    .join("");

  for (const row of listEl.querySelectorAll("[data-select-target]")) {
    row.addEventListener("click", () => {
      state.selectedTargetId = row.dataset.selectTarget;
      renderBigOCurve();
    });
  }
}

function renderMorningHandover() {
  const b = state.briefing;
  if (!b) return;

  document.getElementById("voice-transcript-text").textContent = `"${b.voiceScript}"`;

  const deckContainer = document.getElementById("approval-deck-container");
  const counterTag = document.getElementById("deck-counter-tag");
  const cards = b.certifiedCards ?? [];

  const undecided = cards.filter((c) => !state.approvals[c.target.id]);
  counterTag.textContent = `${cards.length - undecided.length} / ${cards.length} reviewed`;

  if (cards.length === 0) {
    deckContainer.innerHTML = `<p class="voice-transcript">Certified branches appear here as soon as Shadow Twin and SonarQube pass.</p>`;
  } else if (undecided.length === 0) {
    deckContainer.innerHTML = `
      <div class="swipe-card">
        <strong>All ${cards.length} certified branches reviewed</strong>
        <p class="voice-transcript">Decisions saved to runs/approvals.json.</p>
      </div>
    `;
  } else {
    const active = undecided[Math.min(state.deckIndex, undecided.length - 1)];
    const sonarRuns = active.sonarHistory.length;
    const sonarNote = sonarRuns > 1 ? `PASSED (self-healed in ${sonarRuns} turns)` : "PASSED";
    deckContainer.innerHTML = `
      <div id="active-swipe-card" class="swipe-card">
        <div>
          <div class="module-name">${escapeHtml(active.target.name)}</div>
          <div class="module-route">${escapeHtml(active.branchName ?? active.target.routePath)}</div>
        </div>
        <div class="swipe-metrics">
          <div class="swipe-metric-item">Big-O: <strong>${escapeHtml(active.baselineProfile?.detectedClass)} -> ${escapeHtml(active.candidateProfile?.detectedClass)}</strong></div>
          <div class="swipe-metric-item">Speedup: <strong>${active.costImpact?.speedupFactor}x (-${active.costImpact?.latencyReductionPct}%)</strong></div>
          <div class="swipe-metric-item">Shadow: <strong>${active.shadowReport?.parityPct}% (1,000 req)</strong></div>
          <div class="swipe-metric-item">SonarQube: <strong>${escapeHtml(sonarNote)}</strong></div>
        </div>
        <p class="voice-transcript">${escapeHtml(active.tirionReceipts.at(-1)?.summaryText ?? "")}</p>
        <div class="swipe-actions">
          <button id="btn-defer-pr" type="button" class="btn-defer">Defer</button>
          <button id="btn-approve-pr" type="button" class="btn-approve">Approve PR</button>
        </div>
      </div>
    `;

    const submitDecision = async (decision) => {
      const res = await apiPost("/api/control/approve-branch", {
        targetId: active.target.id,
        branchName: active.branchName ?? `nightshift/${active.target.id}`,
        decision
      });
      if (res.approvals) {
        state.approvals = res.approvals;
        renderMorningHandover();
      }
    };

    document.getElementById("btn-defer-pr")?.addEventListener("click", () => submitDecision("deferred"));
    document.getElementById("btn-approve-pr")?.addEventListener("click", () => submitDecision("approved"));

    // Touch swipe gesture support for one-hand phone operation
    const cardEl = document.getElementById("active-swipe-card");
    let touchStartX = 0;
    cardEl?.addEventListener("touchstart", (e) => {
      touchStartX = e.changedTouches[0]?.clientX ?? 0;
    }, { passive: true });
    cardEl?.addEventListener("touchend", (e) => {
      const deltaX = (e.changedTouches[0]?.clientX ?? 0) - touchStartX;
      if (deltaX > 75) submitDecision("approved");
      else if (deltaX < -75) submitDecision("deferred");
    }, { passive: true });
  }

  const rollbacksEl = document.getElementById("honest-rollbacks-list");
  const rollbacks = b.honestRollbacks ?? [];
  if (rollbacks.length === 0) {
    rollbacksEl.innerHTML = `<p class="voice-transcript">No rollbacks triggered in this epoch yet.</p>`;
  } else {
    rollbacksEl.innerHTML = rollbacks
      .map(
        (rb) => `
          <div class="rollback-item">
            <span class="rollback-title">${escapeHtml(rb.target.name)} — Auto-Reverted</span>
            <p class="rollback-reason">${escapeHtml(rb.rollbackReason ?? "Failed differential parity")}</p>
            <span class="mono-tag">Quarantine ID: ${escapeHtml(rb.quarantineMemoryId ?? "omega-quarantined")}</span>
          </div>
        `
      )
      .join("");
  }
}

function renderBlackBoxLogs() {
  const filtered =
    state.logFilter === "all"
      ? state.logs
      : state.logs.filter((entry) => entry.category === state.logFilter);

  document.getElementById("log-count-tag").textContent = `${filtered.length} events`;
  const feed = document.getElementById("blackbox-log-feed");
  feed.innerHTML = filtered
    .slice(-120)
    .reverse()
    .map(
      (entry) => `
        <div class="log-row">
          <span class="log-time">${escapeHtml(entry.timeShort)}</span>
          <span class="log-cat cat-${escapeHtml(entry.category)}">${escapeHtml(entry.category)}</span>
          <span class="log-msg">${escapeHtml(entry.message)}</span>
        </div>
      `
    )
    .join("");
}

function renderAll() {
  renderHeaderAndKpis();
  renderRelayAndCheckpoint();
  renderBigOCurve();
  renderModulesList();
  renderMorningHandover();
  renderBlackBoxLogs();
}

function wireControls() {
  for (const navBtn of document.querySelectorAll(".bottom-nav .nav-btn")) {
    navBtn.addEventListener("click", () => switchView(navBtn.dataset.view));
  }

  for (const filterBtn of document.querySelectorAll("#log-filter-bar button[data-filter]")) {
    filterBtn.addEventListener("click", () => {
      state.logFilter = filterBtn.dataset.filter;
      for (const b of document.querySelectorAll("#log-filter-bar button")) {
        b.classList.toggle("is-selected", b === filterBtn);
      }
      renderBlackBoxLogs();
    });
  }

  document.getElementById("btn-toggle-pause")?.addEventListener("click", async () => {
    if (!state.telemetry) return;
    if (state.telemetry.status === "paused") {
      await apiPost("/api/control/resume");
    } else {
      await apiPost("/api/control/pause");
    }
  });

  document.getElementById("btn-voice-briefing")?.addEventListener("click", () => {
    const script = state.briefing?.voiceScript;
    if (!script || !("speechSynthesis" in window)) return;
    const label = document.getElementById("voice-btn-label");
    if (state.speaking) {
      window.speechSynthesis.cancel();
      state.speaking = false;
      label.textContent = "Play Morning Voice Briefing";
      return;
    }
    const utterance = new SpeechSynthesisUtterance(script);
    utterance.rate = 1.03;
    utterance.onend = () => {
      state.speaking = false;
      label.textContent = "Play Morning Voice Briefing";
    };
    state.speaking = true;
    label.textContent = "Stop Voice Briefing";
    window.speechSynthesis.speak(utterance);
  });
}

async function bootstrap() {
  wireControls();
  try {
    const res = await fetch(apiUrl("/api/state"));
    if (res.ok) {
      const initial = await res.json();
      state.telemetry = initial.telemetry;
      state.briefing = initial.briefing;
      state.logs = initial.logs ?? [];
      state.approvals = initial.approvals ?? {};
      state.lastContactMs = Date.now();
      renderAll();
    }
  } catch {
    state.hostOffline = true;
  }

  const connectSse = () => {
    const es = new EventSource(apiUrl("/api/events"));
    es.addEventListener("telemetry", (ev) => {
      const data = JSON.parse(ev.data);
      state.telemetry = data.telemetry;
      state.briefing = data.briefing;
      state.lastContactMs = Date.now();
      state.hostOffline = false;
      renderAll();
    });
    es.addEventListener("log", (ev) => {
      const entry = JSON.parse(ev.data);
      state.logs.push(entry);
      if (state.logs.length > 250) state.logs.shift();
      state.lastContactMs = Date.now();
      state.hostOffline = false;
      renderBlackBoxLogs();
    });
    es.addEventListener("approvals", (ev) => {
      state.approvals = JSON.parse(ev.data);
      renderMorningHandover();
    });
    es.onerror = () => {
      state.hostOffline = true;
      renderHeaderAndKpis();
      es.close();
      setTimeout(connectSse, 1500);
    };
  };

  connectSse();

  setInterval(() => {
    if (state.telemetry?.status === "running" && Date.now() - state.lastContactMs > 2600) {
      state.hostOffline = true;
      renderHeaderAndKpis();
    }
  }, 1000);
}

bootstrap();
