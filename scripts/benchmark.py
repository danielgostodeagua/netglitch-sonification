"""Benchmark comparativo real entre Abordagem A (psutil) e Abordagem B (UDP estilo ESP32)."""

import argparse
import asyncio
import csv
from dataclasses import asdict, dataclass
import json
from pathlib import Path
import socket
import statistics
import sys
import time

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import psutil
from websockets.asyncio.client import connect
from websockets.asyncio.server import broadcast, serve

from backend.server import TelemetryHub
from backend.sources import PsutilSource, UdpTelemetrySource

EVIDENCE_DIR = ROOT_DIR / "evidence"


@dataclass(frozen=True, slots=True)
class BenchmarkSummary:
    approach: str
    samples: int
    interval_ms: int
    latency_mean_ms: float
    latency_median_ms: float
    latency_p95_ms: float
    latency_max_ms: float
    sample_eval_mean_ms: float
    sample_eval_p95_ms: float
    host_cpu_mean_pct: float
    host_cpu_max_pct: float


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((pct / 100.0) * (len(ordered) - 1)))))
    return ordered[idx]


async def _run_pipeline_benchmark(
    approach: str,
    samples: int,
    interval_ms: int,
    iface: str | None = None,
) -> tuple[BenchmarkSummary, list[dict]]:
    interval_s = max(0.02, interval_ms / 1000.0)
    if approach == "udp":
        source = UdpTelemetrySource(host="127.0.0.1", port=0)
        await source.start()
    else:
        source = PsutilSource(iface=iface)
        await source.start()

    hub = TelemetryHub(interval_s=interval_s, source=source)
    process = psutil.Process()
    process.cpu_percent(interval=None)

    sender_task: asyncio.Task[None] | None = None
    sender_sock: socket.socket | None = None
    if approach == "udp":
        sender_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        target_port = source.bound_port

        async def _udp_emitter() -> None:
            idx = 0
            while True:
                # Alterna tráfego normal com rajadas sintéticas para exercitar o detetor.
                is_burst = 18 <= (idx % 30) < 23
                payload = json.dumps(
                    {
                        "t_capture_ms": int(time.time() * 1000),
                        "rx_bytes_per_sec": 850_000.0 if is_burst else 12_000.0,
                        "tx_bytes_per_sec": 120_000.0 if is_burst else 4_500.0,
                        "packets_per_sec": 780.0 if is_burst else 24.0,
                        "active_connections": 42 if is_burst else 18,
                        "unique_local_ports": 28 if is_burst else 12,
                        "new_ports": 14 if is_burst else 1,
                        "syn_like_connections": 6 if is_burst else 0,
                    }
                ).encode("utf-8")
                sender_sock.sendto(payload, ("127.0.0.1", target_port))
                idx += 1
                await asyncio.sleep(interval_s)

        sender_task = asyncio.create_task(_udp_emitter())
        await asyncio.sleep(interval_s * 1.2)

    latencies_ms: list[float] = []
    eval_ms: list[float] = []
    cpu_samples: list[float] = []
    raw_rows: list[dict] = []

    async with serve(hub.ws_handler, "127.0.0.1", 0, process_request=hub.process_request) as srv:
        ws_port = srv.sockets[0].getsockname()[1]

        async def _timed_stream() -> None:
            while True:
                await asyncio.sleep(interval_s)
                t0 = time.perf_counter()
                snap = hub.source.sample()
                result = hub.detector.evaluate(snap)
                cost = (time.perf_counter() - t0) * 1000.0
                eval_ms.append(cost)
                if not hub.clients:
                    continue
                hub._seq += 1
                payload = json.dumps(
                    {
                        "seq": hub._seq,
                        "t_capture_ms": snap.timestamp_ms,
                        "t_send_ms": int(time.time() * 1000),
                        "eval_ms": round(cost, 3),
                        "state": result.state,
                        "ids_rule": result.ids_rule,
                        "severity": result.severity,
                    },
                    separators=(",", ":"),
                )
                broadcast(hub.clients, payload)

        stream_task = asyncio.create_task(_timed_stream())
        try:
            async with connect(f"ws://127.0.0.1:{ws_port}/ws", open_timeout=5) as ws:
                # 2 amostras de aquecimento para estabilizar timers e cpu_percent.
                for _ in range(2):
                    await asyncio.wait_for(ws.recv(), timeout=5.0)
                eval_ms.clear()
                process.cpu_percent(interval=None)

                for i in range(samples):
                    raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                    t_recv_ms = time.time() * 1000.0
                    msg = json.loads(raw)
                    latency = max(0.0, t_recv_ms - float(msg["t_capture_ms"]))
                    cpu_now = process.cpu_percent(interval=None)
                    step_eval = float(msg.get("eval_ms", 0.0))

                    latencies_ms.append(latency)
                    cpu_samples.append(cpu_now)
                    raw_rows.append(
                        {
                            "approach": approach,
                            "sample": i + 1,
                            "latency_ms": round(latency, 3),
                            "eval_ms": round(step_eval, 3),
                            "cpu_percent": round(cpu_now, 2),
                            "state": msg["state"],
                            "ids_rule": msg["ids_rule"],
                        }
                    )
        finally:
            stream_task.cancel()
            try:
                await stream_task
            except asyncio.CancelledError:
                pass
            if sender_task is not None:
                sender_task.cancel()
                try:
                    await sender_task
                except asyncio.CancelledError:
                    pass
            if sender_sock is not None:
                sender_sock.close()
            await source.stop()

    used_eval = eval_ms[-samples:] if len(eval_ms) >= samples else eval_ms
    summary = BenchmarkSummary(
        approach=approach,
        samples=len(latencies_ms),
        interval_ms=interval_ms,
        latency_mean_ms=round(statistics.fmean(latencies_ms), 2),
        latency_median_ms=round(statistics.median(latencies_ms), 2),
        latency_p95_ms=round(_percentile(latencies_ms, 95), 2),
        latency_max_ms=round(max(latencies_ms), 2),
        sample_eval_mean_ms=round(statistics.fmean(used_eval), 3) if used_eval else 0.0,
        sample_eval_p95_ms=round(_percentile(used_eval, 95), 3) if used_eval else 0.0,
        host_cpu_mean_pct=round(statistics.fmean(cpu_samples), 2),
        host_cpu_max_pct=round(max(cpu_samples), 2),
    )
    return summary, raw_rows


def _write_outputs(summaries: list[BenchmarkSummary], rows: list[dict]) -> None:
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    json_path = EVIDENCE_DIR / "benchmark_results.json"
    csv_path = EVIDENCE_DIR / "benchmark_results.csv"

    json_path.write_text(
        json.dumps(
            {
                "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "summaries": [asdict(s) for s in summaries],
                "rows": rows,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    fieldnames = ["approach", "sample", "latency_ms", "eval_ms", "cpu_percent", "state", "ids_rule"]
    with csv_path.open("w", newline="", encoding="utf-8") as fp:
        writer = csv.DictWriter(fp, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    print(f"Resultados guardados em: {json_path} e {csv_path}")


def _print_table(summaries: list[BenchmarkSummary]) -> None:
    print("\n=== Resumo Comparativo (Abordagem A vs B) ===")
    header = (
        f"{'Modo':<8} {'N':>4} {'Lat média':>10} {'Lat med':>9} {'Lat p95':>9} "
        f"{'Eval média':>11} {'Eval p95':>9} {'CPU méd':>9}"
    )
    print(header)
    print("-" * len(header))
    for s in summaries:
        print(
            f"{s.approach:<8} {s.samples:>4d} {s.latency_mean_ms:>8.2f}ms "
            f"{s.latency_median_ms:>7.2f}ms {s.latency_p95_ms:>7.2f}ms "
            f"{s.sample_eval_mean_ms:>9.3f}ms {s.sample_eval_p95_ms:>7.3f}ms "
            f"{s.host_cpu_mean_pct:>7.2f}%"
        )


async def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark comparativo NetGlitch (psutil vs udp)")
    parser.add_argument("--samples", type=int, default=40, help="Número de amostras por modo (padrão: 40)")
    parser.add_argument("--interval-ms", type=int, default=100, help="Intervalo entre amostras em ms (padrão: 100)")
    parser.add_argument("--iface", default=None, help="Interface opcional para o modo psutil")
    args = parser.parse_args()

    sum_ps, rows_ps = await _run_pipeline_benchmark("psutil", args.samples, args.interval_ms, iface=args.iface)
    sum_udp, rows_udp = await _run_pipeline_benchmark("udp", args.samples, args.interval_ms)

    summaries = [sum_ps, sum_udp]
    _print_table(summaries)
    _write_outputs(summaries, rows_ps + rows_udp)


if __name__ == "__main__":
    asyncio.run(main())
