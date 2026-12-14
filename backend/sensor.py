"""Leitura leve e determinística de métricas de rede local via psutil."""

from dataclasses import dataclass
import sys
import time
import psutil

SYN_LIKE_STATUSES = frozenset({"SYN_SENT", "SYN_RECV"})


@dataclass(frozen=True, slots=True)
class NetworkSnapshot:
    """Instantâneo das métricas agregadas da interface de rede local."""

    timestamp_ms: int
    monotonic_s: float
    bytes_per_sec: float
    packets_per_sec: float
    active_connections: int
    unique_local_ports: int
    syn_like_connections: int
    new_ports: int = 0
    cpu_percent: float = 0.0


class NetworkSampler:
    """Calcula taxas de rede por intervalo usando contadores cumulativos do SO."""

    def __init__(self) -> None:
        self._process = psutil.Process()
        self._process.cpu_percent(interval=None)
        counters = psutil.net_io_counters()
        self._prev_time_s = time.monotonic()
        self._prev_bytes = counters.bytes_sent + counters.bytes_recv
        self._prev_packets = counters.packets_sent + counters.packets_recv
        _, _, _, self._prev_ports = _read_connection_stats()

    def sample(self) -> NetworkSnapshot:
        """Recolhe um novo snapshot com taxas desde a última amostragem."""
        now_ms = int(time.time() * 1000)
        now_s = time.monotonic()
        counters = psutil.net_io_counters()

        total_bytes = counters.bytes_sent + counters.bytes_recv
        total_packets = counters.packets_sent + counters.packets_recv
        dt = max(now_s - self._prev_time_s, 1e-6)

        bytes_per_sec = max(0.0, (total_bytes - self._prev_bytes) / dt)
        packets_per_sec = max(0.0, (total_packets - self._prev_packets) / dt)

        self._prev_time_s = now_s
        self._prev_bytes = total_bytes
        self._prev_packets = total_packets

        active_connections, unique_ports, syn_like, current_ports = _read_connection_stats()
        new_ports = len(current_ports - self._prev_ports)
        self._prev_ports = current_ports

        return NetworkSnapshot(
            timestamp_ms=now_ms,
            monotonic_s=now_s,
            bytes_per_sec=bytes_per_sec,
            packets_per_sec=packets_per_sec,
            active_connections=active_connections,
            unique_local_ports=unique_ports,
            syn_like_connections=syn_like,
            new_ports=new_ports,
            cpu_percent=round(self._process.cpu_percent(interval=None), 1),
        )


def _read_connection_stats() -> tuple[int, int, int, set[int]]:
    """Lê contagem de sockets ativos, portas locais distintas e estados SYN."""
    try:
        connections = psutil.net_connections(kind="inet")
    except (psutil.AccessDenied, psutil.ZombieProcess, OSError):
        return 0, 0, 0, set()

    local_ports: set[int] = set()
    syn_like = 0
    for conn in connections:
        if conn.laddr:
            local_ports.add(conn.laddr.port)
        if conn.status in SYN_LIKE_STATUSES:
            syn_like += 1

    return len(connections), len(local_ports), syn_like, local_ports


def main(interval: float = 0.5, limit: int | None = None) -> None:
    """Executa leitura simples em terminal para verificação rápida."""
    sampler = NetworkSampler()
    count = 0
    try:
        while limit is None or count < limit:
            time.sleep(interval)
            snap = sampler.sample()
            print(
                f"bytes/s={snap.bytes_per_sec:10.1f}  "
                f"packets/s={snap.packets_per_sec:7.1f}  "
                f"conns={snap.active_connections:4d}  "
                f"ports={snap.unique_local_ports:4d}  "
                f"new_ports={snap.new_ports:3d}"
            )
            count += 1
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sample_limit = int(sys.argv[1]) if len(sys.argv) > 1 else None
    main(limit=sample_limit)
