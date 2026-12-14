"""Simulador local controlado de port scan e pico de tráfego para testar o NetGlitch."""

import socket
import sys
import time


def _get_local_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "0.0.0.0"
    finally:
        sock.close()


def run_port_scan(duration_s: float = 2.0, ports_count: int = 24) -> None:
    """Abre vários sockets TCP não-bloqueantes em portas distintas em localhost."""
    print(f"A simular PORT_SCAN local ({ports_count} portas durante {duration_s:.1f}s)...")
    sockets: list[socket.socket] = []
    try:
        for offset in range(ports_count):
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.setblocking(False)
            s.connect_ex(("127.0.0.1", 60100 + offset))
            sockets.append(s)
        time.sleep(duration_s)
    finally:
        for s in sockets:
            s.close()
    print("Simulação de PORT_SCAN terminada.")


def run_traffic_spike(duration_s: float = 2.5) -> None:
    """Envia rajada UDP multicast local (TTL=1) na interface ativa (~1.4 MB/s)."""
    local_ip = _get_local_ip()
    print(f"A simular TRAFFIC_SPIKE na interface {local_ip} durante {duration_s:.1f}s...")
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
    if local_ip != "0.0.0.0":
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local_ip))

    payload = b"N" * 1200
    target = ("239.255.99.99", 59999)
    end_time = time.monotonic() + duration_s
    try:
        while time.monotonic() < end_time:
            for _ in range(35):
                sock.sendto(payload, target)
            time.sleep(0.03)
    finally:
        sock.close()
    print("Simulação de TRAFFIC_SPIKE terminada.")


if __name__ == "__main__":
    mode = sys.argv[1].lower() if len(sys.argv) > 1 else ""
    if mode == "scan":
        run_port_scan()
    elif mode == "spike":
        run_traffic_spike()
    else:
        print("Uso: uv run python scripts/simulate_traffic.py [scan|spike]")
        sys.exit(1)
