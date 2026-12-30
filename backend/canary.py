"""Portas canário (honeypot TCP estritamente passivo) para deteção de scans e IP de origem."""

import asyncio
from dataclasses import dataclass
import time

DEFAULT_CANARY_PORTS: tuple[int, ...] = (2222, 2323, 3389, 4444, 8081)


@dataclass(frozen=True, slots=True)
class CanaryHit:
    """Registo de tentativa de ligação numa porta canário."""

    timestamp_ms: int
    src_ip: str
    port: int


class CanaryMonitor:
    """Escuta portas TCP de engodo sem enviar payload e regista tentativas com IP."""

    def __init__(self, host: str = "127.0.0.1", ports: tuple[int, ...] = DEFAULT_CANARY_PORTS) -> None:
        self.host = host
        self.requested_ports = ports
        self.active_ports: list[int] = []
        self._servers: list[asyncio.AbstractServer] = []
        self._pending_hits: list[CanaryHit] = []

    async def start(self) -> list[int]:
        """Inicia listeners TCP passivos; ignora portas já ocupadas no SO."""
        self.active_ports = []
        for port in self.requested_ports:
            try:
                server = await asyncio.start_server(self._handle_connection, self.host, port)
            except OSError as exc:
                print(f"[AVISO] Porta canário {self.host}:{port} indisponível ({exc}); a ignorar.")
                continue

            bound_port = port
            if server.sockets:
                bound_port = int(server.sockets[0].getsockname()[1])
            self._servers.append(server)
            self.active_ports.append(bound_port)

        return list(self.active_ports)

    async def _handle_connection(
        self,
        _reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            peer = writer.get_extra_info("peername")
            sock = writer.get_extra_info("sockname")
            src_ip = str(peer[0]) if peer else "desconhecido"
            port = int(sock[1]) if sock else 0
            self._pending_hits.append(
                CanaryHit(
                    timestamp_ms=int(time.time() * 1000),
                    src_ip=src_ip,
                    port=port,
                )
            )
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

    def drain_hits(self) -> list[CanaryHit]:
        """Devolve e limpa as tentativas acumuladas desde a última recolha."""
        if not self._pending_hits:
            return []
        hits = self._pending_hits
        self._pending_hits = []
        return hits

    async def stop(self) -> None:
        """Encerra todas as portas canário abertas."""
        servers = self._servers
        self._servers = []
        for server in servers:
            server.close()
        for server in servers:
            try:
                await server.wait_closed()
            except OSError:
                pass
        self.active_ports = []
