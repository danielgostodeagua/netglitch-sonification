/** Serialização e download local de evidências de telemetria em CSV e JSON. */

const CSV_COLUMNS = [
  "seq",
  "timestamp_iso",
  "t_capture_ms",
  "t_send_ms",
  "t_browser_recv_ms",
  "latency_ms",
  "fps",
  "cpu_percent",
  "bytes_per_sec",
  "rx_bytes_per_sec",
  "tx_bytes_per_sec",
  "packets_per_sec",
  "active_connections",
  "unique_local_ports",
  "new_ports",
  "canary_hits",
  "canary_ports_hit",
  "source_ip",
  "source",
  "state",
  "anomaly_type",
  "direction",
  "port_entropy",
  "ids_rule",
  "ids_reason",
  "severity",
];

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function recordsToCsv(records) {
  const header = CSV_COLUMNS.join(",");
  const rows = records.map((rec) =>
    CSV_COLUMNS.map((col) => escapeCsvCell(rec[col])).join(",")
  );
  return [header, ...rows].join("\n");
}

export function recordsToJson(records) {
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      sample_count: records.length,
      records,
    },
    null,
    2
  );
}

export function buildFilename(ext) {
  const iso = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `netglitch-evidence-${iso}.${ext}`;
}

export function downloadTextFile(filename, mimeType, content) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
