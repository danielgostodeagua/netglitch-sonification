import { AudioEngine } from "/js/audio_engine.js";
import {
  buildFilename,
  downloadTextFile,
  recordsToCsv,
  recordsToJson,
} from "/js/evidence_exporter.js";
import { VisualEngine } from "/js/visual_engine.js";

const canvas = document.getElementById("gl-canvas");
const hud = document.getElementById("hud");
const toggleHudBtn = document.getElementById("toggle-hud-btn");
const stateBadge = document.getElementById("state-badge");
const folderInput = document.getElementById("folder-input");
const dropOverlay = document.getElementById("drop-overlay");
const audioBtn = document.getElementById("audio-btn");
const volumeSlider = document.getElementById("volume-slider");
const volumeValue = document.getElementById("volume-value");
const imagesStatus = document.getElementById("images-status");

const elAnomaly = document.getElementById("metric-anomaly");
const elSeverity = document.getElementById("metric-severity");
const elSeverityBar = document.getElementById("severity-bar");
const elFps = document.getElementById("metric-fps");
const elLatency = document.getElementById("metric-latency");
const elBytes = document.getElementById("metric-bytes");
const elPps = document.getElementById("metric-pps");
const elRx = document.getElementById("metric-rx");
const elTx = document.getElementById("metric-tx");
const elConns = document.getElementById("metric-conns");
const elCpu = document.getElementById("metric-cpu");
const elWsStatus = document.getElementById("ws-status");
const elEventsCount = document.getElementById("metric-events");
const elSrcIp = document.getElementById("metric-src-ip");
const elCanaries = document.getElementById("metric-canaries");
const elEntropy = document.getElementById("metric-entropy");
const elIdsRule = document.getElementById("metric-ids-rule");
const elIdsReason = document.getElementById("ids-reason");
const elEventsList = document.getElementById("events-list");
const elSamplesCount = document.getElementById("samples-count");
const exportCsvBtn = document.getElementById("export-csv-btn");
const exportJsonBtn = document.getElementById("export-json-btn");

const elBass = document.getElementById("fft-bass");
const elMid = document.getElementById("fft-mid");
const elTreble = document.getElementById("fft-treble");

const audioEngine = new AudioEngine();
const visualEngine = new VisualEngine(canvas);

let latestTelemetry = {
  state: "DISCONNECTED",
  anomaly_type: "NONE",
  severity: 0,
  bytes_per_sec: 0,
  packets_per_sec: 0,
  active_connections: 0,
  unique_local_ports: 0,
};

let reconnectDelayMs = 500;
let frameCount = 0;
let fpsWindowStart = performance.now();
let currentFps = 0;
let lastLoggedState = null;
let lastLoggedType = null;
let anomalyEventsCount = 0;
const MAX_EVENT_ITEMS = 6;
const MAX_TELEMETRY_RECORDS = 2000;
const telemetryRecords = [];

// Controlos da interface
toggleHudBtn.addEventListener("click", () => {
  const collapsed = hud.classList.toggle("collapsed");
  toggleHudBtn.textContent = collapsed ? "+" : "–";
});

audioBtn.addEventListener("click", async () => {
  const active = await audioEngine.toggle();
  audioBtn.textContent = active ? "Silenciar Áudio" : "Iniciar Áudio";
  audioBtn.classList.toggle("active", active);
});

volumeSlider.addEventListener("input", () => {
  const v = Number(volumeSlider.value);
  audioEngine.setVolume(v);
  volumeValue.textContent = `${Math.round(v * 100)}%`;
});

folderInput.addEventListener("change", async () => {
  await handleFiles(folderInput.files);
});

window.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropOverlay.classList.remove("hidden");
});

window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) {
    dropOverlay.classList.add("hidden");
  }
});

window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropOverlay.classList.add("hidden");
  if (e.dataTransfer?.files?.length) {
    await handleFiles(e.dataTransfer.files);
  }
});

window.addEventListener("resize", () => visualEngine.resize());

exportCsvBtn.addEventListener("click", () => {
  if (telemetryRecords.length === 0) return;
  downloadTextFile(buildFilename("csv"), "text/csv;charset=utf-8", recordsToCsv(telemetryRecords));
});

exportJsonBtn.addEventListener("click", () => {
  if (telemetryRecords.length === 0) return;
  downloadTextFile(
    buildFilename("json"),
    "application/json;charset=utf-8",
    recordsToJson(telemetryRecords)
  );
});

async function handleFiles(fileList) {
  const count = await visualEngine.loadImageFiles(fileList);
  imagesStatus.textContent =
    count > 0
      ? `${count} imagem(ns) local(is) carregada(s)`
      : "Nenhuma imagem válida encontrada (modo procedural)";
}

function connectWebSocket() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${location.host}/ws`;
  elWsStatus.textContent = "A ligar...";

  const ws = new WebSocket(wsUrl);

  ws.addEventListener("open", () => {
    reconnectDelayMs = 500;
    elWsStatus.textContent = "Ligado";
    audioEngine.setStandby(false);
  });

  ws.addEventListener("message", (event) => {
    const data = JSON.parse(event.data);
    latestTelemetry = data;

    const nowBrowserMs = Date.now();
    const latencyMs = Math.max(0, nowBrowserMs - (data.t_capture_ms ?? nowBrowserMs));
    recordTelemetrySample(data, nowBrowserMs, latencyMs);
    updateHud(data, latencyMs);
    audioEngine.update(data);
  });

  ws.addEventListener("close", () => {
    elWsStatus.textContent = `A reconectar (${reconnectDelayMs / 1000}s)...`;
    latestTelemetry = { ...latestTelemetry, state: "DISCONNECTED", severity: 0 };
    updateBadge("DISCONNECTED");
    recordStateTransition("DISCONNECTED", "WS_CLOSED", 0);
    audioEngine.setStandby(true);

    setTimeout(connectWebSocket, reconnectDelayMs);
    reconnectDelayMs = Math.min(5000, reconnectDelayMs * 2);
  });
}

function recordTelemetrySample(data, nowBrowserMs, latencyMs) {
  telemetryRecords.push({
    seq: data.seq ?? 0,
    timestamp_iso: new Date(data.t_capture_ms ?? nowBrowserMs).toISOString(),
    t_capture_ms: data.t_capture_ms ?? nowBrowserMs,
    t_send_ms: data.t_send_ms ?? nowBrowserMs,
    t_browser_recv_ms: nowBrowserMs,
    latency_ms: latencyMs,
    fps: currentFps,
    cpu_percent: data.cpu_percent ?? 0,
    bytes_per_sec: data.bytes_per_sec ?? 0,
    rx_bytes_per_sec: data.rx_bytes_per_sec ?? 0,
    tx_bytes_per_sec: data.tx_bytes_per_sec ?? 0,
    packets_per_sec: data.packets_per_sec ?? 0,
    active_connections: data.active_connections ?? 0,
    unique_local_ports: data.unique_local_ports ?? 0,
    new_ports: data.new_ports ?? 0,
    canary_hits: data.canary_hits ?? 0,
    canary_ports_hit: Array.isArray(data.canary_ports_hit) ? data.canary_ports_hit.join("|") : "",
    source_ip: data.source_ip ?? "",
    source: data.source ?? "psutil",
    state: data.state ?? "UNKNOWN",
    anomaly_type: data.anomaly_type ?? "NONE",
    direction: data.direction ?? "NONE",
    port_entropy: data.port_entropy ?? 0,
    ids_rule: data.ids_rule ?? "NONE",
    ids_reason: data.ids_reason ?? "",
    severity: data.severity ?? 0,
  });
  if (telemetryRecords.length > MAX_TELEMETRY_RECORDS) {
    telemetryRecords.shift();
  }
  elSamplesCount.textContent = `${telemetryRecords.length} amostras`;
  exportCsvBtn.disabled = false;
  exportJsonBtn.disabled = false;
}

function updateBadge(state) {
  stateBadge.textContent = state;
  stateBadge.className = "badge";
  if (state === "NORMAL") stateBadge.classList.add("badge-normal");
  else if (state === "ANOMALY") stateBadge.classList.add("badge-anomaly");
  else if (state === "THROTTLED") stateBadge.classList.add("badge-throttled");
  else stateBadge.classList.add("badge-disconnected");
}

function updateHud(data, latencyMs) {
  updateBadge(data.state);
  const pct = Math.round((data.severity ?? 0) * 100);
  const dir = data.direction && data.direction !== "NONE" ? ` (${data.direction})` : "";
  const hitPorts = Array.isArray(data.canary_ports_hit) ? data.canary_ports_hit : [];
  const activePorts = Array.isArray(data.canary_active_ports) ? data.canary_active_ports : [];
  const canarySuffix = hitPorts.length > 0 ? ` [${hitPorts.join(",")}]` : "";
  const anomalyLabel = `${data.anomaly_type ?? "NONE"}${dir}${canarySuffix}`;

  elAnomaly.textContent = anomalyLabel;
  elSeverity.textContent = `${pct}%`;
  elSeverityBar.style.width = `${pct}%`;
  elLatency.textContent = `${latencyMs} ms`;
  elBytes.textContent = formatBytesRate(data.bytes_per_sec ?? 0);
  elPps.textContent = (data.packets_per_sec ?? 0).toFixed(1);
  elRx.textContent = formatBytesRate(data.rx_bytes_per_sec ?? 0);
  elTx.textContent = formatBytesRate(data.tx_bytes_per_sec ?? 0);
  elConns.textContent = `${data.active_connections ?? 0} / ${data.unique_local_ports ?? 0}`;
  elCpu.textContent = `${(data.cpu_percent ?? 0).toFixed(1)}%`;
  elSrcIp.textContent = data.source_ip ? data.source_ip : "--";
  elCanaries.textContent =
    hitPorts.length > 0
      ? `HIT: ${hitPorts.join(", ")}`
      : activePorts.length > 0
        ? `${activePorts.length} ativas`
        : "desativadas";
  elEntropy.textContent = `${(data.port_entropy ?? 0).toFixed(2)} bits`;
  elIdsRule.textContent = data.ids_rule ?? "NONE";
  elIdsReason.textContent = data.ids_reason ?? "";

  const logDetail =
    data.ids_rule && data.ids_rule !== "NONE"
      ? `[${data.ids_rule}] ${data.ids_reason || anomalyLabel}`
      : anomalyLabel;
  recordStateTransition(data.state, logDetail, pct);
}

function recordStateTransition(state, anomalyType, severityPct) {
  if (state === lastLoggedState && anomalyType === lastLoggedType) return;

  const isFirst = lastLoggedState === null;
  lastLoggedState = state;
  lastLoggedType = anomalyType;
  if (isFirst && state === "NORMAL") {
    appendEventItem(state, "Ligado em estado NORMAL");
    return;
  }

  if (state === "ANOMALY" || state === "THROTTLED") {
    anomalyEventsCount += 1;
    elEventsCount.textContent = String(anomalyEventsCount);
    appendEventItem(state, `${state} (${anomalyType}) · ${severityPct}%`);
  } else if (state === "NORMAL") {
    appendEventItem(state, "NORMAL (recuperado)");
  } else {
    appendEventItem(state, "DISCONNECTED (standby)");
  }
}

function appendEventItem(state, summary) {
  const empty = elEventsList.querySelector(".event-empty");
  if (empty) empty.remove();

  const nowStr = new Date().toLocaleTimeString("pt-PT", { hour12: false });
  const li = document.createElement("li");
  if (state === "NORMAL") li.className = "event-normal";
  else if (state === "ANOMALY") li.className = "event-anomaly";
  else if (state === "THROTTLED") li.className = "event-throttled";
  li.textContent = `${nowStr} · ${summary}`;

  elEventsList.prepend(li);
  while (elEventsList.children.length > MAX_EVENT_ITEMS) {
    elEventsList.lastElementChild.remove();
  }
}

function formatBytesRate(bps) {
  if (bps < 1024) return `${bps.toFixed(0)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}

function renderLoop(nowMs) {
  frameCount += 1;
  if (nowMs - fpsWindowStart >= 500) {
    currentFps = Math.round((frameCount * 1000) / (nowMs - fpsWindowStart));
    elFps.textContent = String(currentFps);
    frameCount = 0;
    fpsWindowStart = nowMs;
  }

  const bands = audioEngine.getBands();
  elBass.style.width = `${Math.round(bands.bass * 100)}%`;
  elMid.style.width = `${Math.round(bands.mid * 100)}%`;
  elTreble.style.width = `${Math.round(bands.treble * 100)}%`;

  visualEngine.render(nowMs, latestTelemetry, bands);
  requestAnimationFrame(renderLoop);
}

connectWebSocket();
requestAnimationFrame(renderLoop);
