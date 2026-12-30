"""Servidor único HTTP (estático) + WebSocket de telemetria em tempo real."""

import argparse
import asyncio
from dataclasses import replace
from http import HTTPStatus
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
import webbrowser

from websockets.asyncio.server import ServerConnection, broadcast, serve
from websockets.datastructures import Headers
from websockets.http11 import Request, Response

from backend.canary import CanaryMonitor, DEFAULT_CANARY_PORTS
from backend.detector import AnomalyDetector
from backend.sensor import list_interfaces
from backend.sources import PsutilSource, TelemetrySource, start_source_with_fallback

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
}


def build_static_response(raw_path: str, frontend_dir: Path = FRONTEND_DIR) -> Response:
    """Resolve um caminho HTTP para um ficheiro estático seguro dentro de frontend/."""
    clean_path = raw_path.split("?", 1)[0].lstrip("/")
    if clean_path == "":
        clean_path = "index.html"

    root = frontend_dir.resolve()
    target = (root / clean_path).resolve()
    if root not in target.parents and target != root:
        return Response(
            HTTPStatus.FORBIDDEN,
            "Forbidden",
            Headers({"Content-Type": "text/plain; charset=utf-8"}),
            b"403 Forbidden",
        )

    if not target.is_file():
        return Response(
            HTTPStatus.NOT_FOUND,
            "Not Found",
            Headers({"Content-Type": "text/plain; charset=utf-8"}),
            b"404 Not Found",
        )

    content_type = MIME_TYPES.get(target.suffix.lower(), "application/octet-stream")
    data = target.read_bytes()
    return Response(
        HTTPStatus.OK,
        "OK",
        Headers(
            {
                "Content-Type": content_type,
                "Content-Length": str(len(data)),
                "Cache-Control": "no-store",
            }
        ),
        data,
    )


class TelemetryHub:
    """Gere clientes WebSocket, amostragem, deteção e throttling."""

    def __init__(
        self,
        interval_s: float = 0.15,
        throttle_interval_s: float = 0.30,
        source: TelemetrySource | None = None,
        canary: CanaryMonitor | None = None,
    ) -> None:
        self.interval_s = interval_s
        self.throttle_interval_s = throttle_interval_s
        self.clients: set[ServerConnection] = set()
        self.source: TelemetrySource = source or PsutilSource()
        self.canary = canary
        self.detector = AnomalyDetector()
        self._seq = 0
        self._last_broadcast_s = 0.0

    async def ws_handler(self, websocket: ServerConnection) -> None:
        self.clients.add(websocket)
        try:
            async for _ in websocket:
                # Mantém ligação aberta; o fluxo principal é server -> client.
                pass
        finally:
            self.clients.discard(websocket)

    def process_request(self, _connection: ServerConnection, request: Request) -> Response | None:
        route = request.path.split("?", 1)[0]
        if route == "/ws":
            return None
        return build_static_response(request.path)

    async def stream_loop(self) -> None:
        while True:
            await asyncio.sleep(self.interval_s)
            snap = self.source.sample()
            if self.canary is not None:
                hits = self.canary.drain_hits()
                if hits:
                    hit_ports = tuple(sorted({h.port for h in hits}))
                    snap = replace(
                        snap,
                        canary_hits=len(hits),
                        canary_ports_hit=hit_ports,
                        source_ip=hits[-1].src_ip,
                    )
            result = self.detector.evaluate(snap)

            now_s = time.monotonic()
            if result.state == "THROTTLED" and (now_s - self._last_broadcast_s) < self.throttle_interval_s:
                continue

            if not self.clients:
                continue

            self._seq += 1
            self._last_broadcast_s = now_s
            payload = json.dumps(
                {
                    "seq": self._seq,
                    "t_capture_ms": snap.timestamp_ms,
                    "t_send_ms": int(time.time() * 1000),
                    "bytes_per_sec": round(snap.bytes_per_sec, 2),
                    "rx_bytes_per_sec": round(snap.rx_bytes_per_sec, 2),
                    "tx_bytes_per_sec": round(snap.tx_bytes_per_sec, 2),
                    "packets_per_sec": round(snap.packets_per_sec, 2),
                    "active_connections": snap.active_connections,
                    "unique_local_ports": snap.unique_local_ports,
                    "new_ports": snap.new_ports,
                    "syn_like_connections": snap.syn_like_connections,
                    "canary_hits": snap.canary_hits,
                    "canary_ports_hit": list(result.canary_ports_hit),
                    "canary_active_ports": self.canary.active_ports if self.canary else [],
                    "source_ip": result.source_ip,
                    "cpu_percent": snap.cpu_percent,
                    "source": self.source.source_name,
                    "state": result.state,
                    "anomaly_type": result.anomaly_type,
                    "direction": result.direction,
                    "port_entropy": result.port_entropy,
                    "ids_rule": result.ids_rule,
                    "ids_reason": result.ids_reason,
                    "severity": result.severity,
                    "baseline_bytes_per_sec": result.baseline_bytes_per_sec,
                    "baseline_packets_per_sec": result.baseline_packets_per_sec,
                },
                separators=(",", ":"),
            )
            broadcast(self.clients, payload)


def _open_ui_window(url: str) -> None:
    """Abre a interface em modo janela de app (Edge/Chrome) ou no browser padrão."""
    candidates = ("msedge", "chrome", "chromium", "google-chrome")
    if sys.platform == "win32":
        candidates += (
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        )
    for exe in candidates:
        path = shutil.which(exe) or (exe if Path(exe).is_file() else None)
        if path:
            try:
                subprocess.Popen([path, f"--app={url}"])
                return
            except OSError:
                continue
    webbrowser.open(url)


async def run_server(
    host: str,
    port: int,
    interval_ms: int,
    source_mode: str = "psutil",
    udp_host: str = "127.0.0.1",
    udp_port: int = 9000,
    iface: str | None = None,
    canary_ports: tuple[int, ...] = DEFAULT_CANARY_PORTS,
    open_window: bool = False,
) -> None:
    source = await start_source_with_fallback(
        source_mode,
        udp_host=udp_host,
        udp_port=udp_port,
        iface=iface,
    )
    canary: CanaryMonitor | None = None
    if canary_ports:
        canary = CanaryMonitor(host=host, ports=canary_ports)
        await canary.start()

    hub = TelemetryHub(interval_s=max(0.05, interval_ms / 1000.0), source=source, canary=canary)
    try:
        async with serve(
            hub.ws_handler,
            host,
            port,
            process_request=hub.process_request,
            max_queue=4,
        ):
            extra = f" | UDP {udp_host}:{udp_port}" if source.source_name == "udp" else ""
            if iface and source.source_name != "udp":
                extra += f" | iface: {iface}"
            if canary is not None:
                extra += f" | canários: {canary.active_ports}"
            print(
                f"NetGlitch ativo em http://{host}:{port}  "
                f"(WebSocket: ws://{host}:{port}/ws | fonte: {source.source_name}{extra})"
            )
            if open_window:
                ui_host = "127.0.0.1" if host == "0.0.0.0" else host
                _open_ui_window(f"http://{ui_host}:{port}")
            await hub.stream_loop()
    finally:
        if canary is not None:
            await canary.stop()
        await source.stop()


def _parse_canary_ports(raw: str) -> tuple[int, ...]:
    ports = []
    for item in raw.split(","):
        text = item.strip()
        if not text:
            continue
        port = int(text)
        if not 1 <= port <= 65535:
            raise ValueError(f"Porta canário inválida: {port}")
        ports.append(port)
    return tuple(ports)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Servidor HTTP/WebSocket do NetGlitch")
    parser.add_argument("--host", default="127.0.0.1", help="Endereço de escuta (padrão: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Porta HTTP/WS (padrão: 8000)")
    parser.add_argument("--interval-ms", type=int, default=150, help="Intervalo de amostragem em ms")
    parser.add_argument(
        "--source",
        choices=("psutil", "udp", "scapy"),
        default="psutil",
        help="Fonte de telemetria (psutil, udp ou scapy opcional)",
    )
    parser.add_argument("--udp-host", default="127.0.0.1", help="IP de escuta UDP (modo udp)")
    parser.add_argument("--udp-port", type=int, default=9000, help="Porta UDP (modo udp)")
    parser.add_argument(
        "--iface",
        default=None,
        help="Interface de rede opcional (ex.: WiFi, Ethernet) para psutil e scapy",
    )
    parser.add_argument(
        "--list-ifaces",
        action="store_true",
        help="Lista as interfaces de rede disponíveis e termina",
    )
    parser.add_argument(
        "--canary-ports",
        default=",".join(str(p) for p in DEFAULT_CANARY_PORTS),
        help="Portas TCP canário separadas por vírgula (padrão: 2222,2323,3389,4444,8081)",
    )
    parser.add_argument(
        "--no-canary",
        action="store_true",
        help="Desativa as portas canário passivas",
    )
    parser.add_argument(
        "--open",
        action="store_true",
        help="Abre a interface automaticamente em janela de app (Edge/Chrome) ou browser",
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    if args.list_ifaces:
        for name in list_interfaces():
            print(name)
        sys.exit(0)
    try:
        canary_ports = () if args.no_canary else _parse_canary_ports(args.canary_ports)
        asyncio.run(
            run_server(
                args.host,
                args.port,
                args.interval_ms,
                source_mode=args.source,
                udp_host=args.udp_host,
                udp_port=args.udp_port,
                iface=args.iface,
                canary_ports=canary_ports,
                open_window=args.open,
            )
        )
    except ValueError as exc:
        print(f"[ERRO] {exc}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("\nServidor terminado.")
