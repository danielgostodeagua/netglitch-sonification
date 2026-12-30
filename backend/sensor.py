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
    rx_bytes_per_sec: float = 0.0
    tx_bytes_per_sec: float = 0.0


def list_interfaces() -> list[str]:
    """Devolve a lista ordenada de interfaces de rede conhecidas pelo psutil."""
    return sorted(psutil.net_io_counters(pernic=True).keys())


def _read_io_counters(iface: str | None) -> tuple[int, int, int, int]:
    """Devolve (bytes_recv, bytes_sent, packets_recv, packets_sent)."""
    if iface is None:
        c = psutil.net_io_counters()
        return c.bytes_recv, c.bytes_sent, c.packets_recv, c.packets_sent

    per_nic = psutil.net_io_counters(pernic=True)
    if iface not in per_nic:
        available = ", ".join(sorted(per_nic.keys()))
        raise ValueError(f"Interface '{iface}' não encontrada. Disponíveis: {available}")
    c = per_nic[iface]
    return c.bytes_recv, c.bytes_sent, c.packets_recv, c.packets_sent


class NetworkSampler:
    """Calcula taxas de rede (total, RX e TX) usando contadores cumulativos do SO."""

    def __init__(self, iface: str | None = None) -> None:
        self.iface = iface
        self._process = psutil.Process()
        self._process.cpu_percent(interval=None)
        rx_b, tx_b, rx_p, tx_p = _read_io_counters(self.iface)
        self._prev_time_s = time.monotonic()
        self._prev_rx_bytes = rx_b
        self._prev_tx_bytes = tx_b
        self._prev_packets = rx_p + tx_p
        _, _, _, self._prev_ports = _read_connection_stats()

    def sample(self) -> NetworkSnapshot:
        """Recolhe um novo snapshot com taxas desde a última amostragem."""
        now_ms = int(time.time() * 1000)
        now_s = time.monotonic()
        rx_b, tx_b, rx_p, tx_p = _read_io_counters(self.iface)

        total_packets = rx_p + tx_p
        dt = max(now_s - self._prev_time_s, 1e-6)

        rx_bytes_per_sec = max(0.0, (rx_b - self._prev_rx_bytes) / dt)
        tx_bytes_per_sec = max(0.0, (tx_b - self._prev_tx_bytes) / dt)
        bytes_per_sec = rx_bytes_per_sec + tx_bytes_per_sec
        packets_per_sec = max(0.0, (total_packets - self._prev_packets) / dt)

        self._prev_time_s = now_s
        self._prev_rx_bytes = rx_b
        self._prev_tx_bytes = tx_b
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
            rx_bytes_per_sec=rx_bytes_per_sec,
            tx_bytes_per_sec=tx_bytes_per_sec,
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


def main(interval: float = 0.5, limit: int | None = None, iface: str | None = None) -> None:
    """Executa leitura simples em terminal para verificação rápida."""
    sampler = NetworkSampler(iface=iface)
    count = 0
    try:
        while limit is None or count < limit:
            time.sleep(interval)
            snap = sampler.sample()
            print(
                f"rx={snap.rx_bytes_per_sec:10.1f}  "
                f"tx={snap.tx_bytes_per_sec:10.1f}  "
                f"pps={snap.packets_per_sec:7.1f}  "
                f"conns={snap.active_connections:4d}  "
                f"ports={snap.unique_local_ports:4d}  "
                f"new_ports={snap.new_ports:3d}"
            )
            count += 1
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sample_limit = int(sys.argv[1]) if len(sys.argv) > 1 else None
    iface_arg = sys.argv[2] if len(sys.argv) > 2 else None
    main(limit=sample_limit, iface=iface_arg)
