"""Servidor único HTTP (estático) + WebSocket de telemetria em tempo real."""

import argparse
import asyncio
from http import HTTPStatus
import json
from pathlib import Path
import time

from websockets.asyncio.server import ServerConnection, broadcast, serve
from websockets.datastructures import Headers
from websockets.http11 import Request, Response

from backend.detector import AnomalyDetector
from backend.sensor import NetworkSampler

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

    def __init__(self, interval_s: float = 0.15, throttle_interval_s: float = 0.30) -> None:
        self.interval_s = interval_s
        self.throttle_interval_s = throttle_interval_s
        self.clients: set[ServerConnection] = set()
        self.sampler = NetworkSampler()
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
            snap = self.sampler.sample()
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
                    "packets_per_sec": round(snap.packets_per_sec, 2),
                    "active_connections": snap.active_connections,
                    "unique_local_ports": snap.unique_local_ports,
                    "new_ports": snap.new_ports,
                    "syn_like_connections": snap.syn_like_connections,
                    "cpu_percent": snap.cpu_percent,
                    "state": result.state,
                    "anomaly_type": result.anomaly_type,
                    "severity": result.severity,
                    "baseline_bytes_per_sec": result.baseline_bytes_per_sec,
                    "baseline_packets_per_sec": result.baseline_packets_per_sec,
                },
                separators=(",", ":"),
            )
            broadcast(self.clients, payload)


async def run_server(host: str, port: int, interval_ms: int) -> None:
    hub = TelemetryHub(interval_s=max(0.05, interval_ms / 1000.0))
    async with serve(
        hub.ws_handler,
        host,
        port,
        process_request=hub.process_request,
        max_queue=4,
    ):
        print(f"NetGlitch ativo em http://{host}:{port}  (WebSocket: ws://{host}:{port}/ws)")
        await hub.stream_loop()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Servidor HTTP/WebSocket do NetGlitch")
    parser.add_argument("--host", default="127.0.0.1", help="Endereço de escuta (padrão: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Porta HTTP/WS (padrão: 8000)")
    parser.add_argument("--interval-ms", type=int, default=150, help="Intervalo de amostragem em ms")
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    try:
        asyncio.run(run_server(args.host, args.port, args.interval_ms))
    except KeyboardInterrupt:
        print("\nServidor terminado.")
