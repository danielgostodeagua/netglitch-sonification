"""Leitura mínima de contadores de tráfego de rede local via psutil."""

import sys
import time
import psutil


def read_counters() -> tuple[float, int, int]:
    """Devolve (timestamp_s, total_bytes, total_packets) atuais do sistema."""
    counters = psutil.net_io_counters()
    return (
        time.monotonic(),
        counters.bytes_sent + counters.bytes_recv,
        counters.packets_sent + counters.packets_recv,
    )


def main(interval: float = 0.5, limit: int | None = None) -> None:
    prev = read_counters()
    count = 0
    try:
        while limit is None or count < limit:
            time.sleep(interval)
            curr = read_counters()
            dt = curr[0] - prev[0]
            if dt > 0:
                bytes_per_sec = (curr[1] - prev[1]) / dt
                packets_per_sec = (curr[2] - prev[2]) / dt
                print(f"bytes/s={bytes_per_sec:10.1f}  packets/s={packets_per_sec:7.1f}")
            prev = curr
            count += 1
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sample_limit = int(sys.argv[1]) if len(sys.argv) > 1 else None
    main(limit=sample_limit)
