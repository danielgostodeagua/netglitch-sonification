"""Fontes de telemetria intercambiáveis: psutil (Abordagem A), UDP (Abordagem B) e scapy opcional."""

import asyncio
import json
import threading
import time
from typing import Protocol

import psutil

from backend.sensor import NetworkSampler, NetworkSnapshot


class TelemetrySource(Protocol):
    """Interface comum para qualquer coletor ou recetor de telemetria."""

    source_name: str

    async def start(self) -> None: ...
    def sample(self) -> NetworkSnapshot: ...
    async def stop(self) -> None: ...


class PsutilSource:
    """Abordagem A portátil: leitura local de contadores e sockets via psutil."""

    def __init__(self, source_name: str = "psutil", iface: str | None = None) -> None:
        self.source_name = source_name
        self.iface = iface
        self._sampler = NetworkSampler(iface=iface)

    async def start(self) -> None:
        pass

    def sample(self) -> NetworkSnapshot:
        return self._sampler.sample()

    async def stop(self) -> None:
        pass


class _UdpJsonProtocol(asyncio.DatagramProtocol):
    """Protocolo asyncio leve para receber datagramas JSON de sensores externos (ex.: ESP32)."""

    def __init__(self, owner: "UdpTelemetrySource") -> None:
        self._owner = owner

    def datagram_received(self, data: bytes, _addr: tuple[str, int]) -> None:
        try:
            parsed = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return
        if isinstance(parsed, dict):
            self._owner.ingest_packet(parsed)


class UdpTelemetrySource:
    """Abordagem B: recetor UDP de telemetria externa (ESP32 ou emissor de referência)."""

    def __init__(self, host: str = "127.0.0.1", port: int = 9000, stale_after_s: float = 2.0) -> None:
        self.source_name = "udp"
        self.host = host
        self.port = port
        self.stale_after_s = stale_after_s
        self.bound_port: int = port

        self._process = psutil.Process()
        self._process.cpu_percent(interval=None)
        self._transport: asyncio.DatagramTransport | None = None
        self._latest: dict | None = None
        self._last_rx_monotonic: float = 0.0
        self._last_rx_wall_ms: int = 0
        self._pending_new_ports: int = 0

    async def start(self) -> None:
        loop = asyncio.get_running_loop()
        transport, _ = await loop.create_datagram_endpoint(
            lambda: _UdpJsonProtocol(self),
            local_addr=(self.host, self.port),
        )
        self._transport = transport
        sockname = transport.get_extra_info("sockname")
        if sockname:
            self.bound_port = int(sockname[1])

    def ingest_packet(self, payload: dict) -> None:
        self._latest = payload
        self._last_rx_monotonic = time.monotonic()
        self._last_rx_wall_ms = int(time.time() * 1000)
        self._pending_new_ports += max(0, int(payload.get("new_ports", 0)))

    def sample(self) -> NetworkSnapshot:
        now_ms = int(time.time() * 1000)
        now_s = time.monotonic()
        cpu_pct = round(self._process.cpu_percent(interval=None), 1)

        if self._latest is None or (now_s - self._last_rx_monotonic) > self.stale_after_s:
            self._pending_new_ports = 0
            return NetworkSnapshot(
                timestamp_ms=now_ms,
                monotonic_s=now_s,
                bytes_per_sec=0.0,
                packets_per_sec=0.0,
                active_connections=0,
                unique_local_ports=0,
                syn_like_connections=0,
                new_ports=0,
                cpu_percent=cpu_pct,
            )

        data = self._latest
        new_ports = self._pending_new_ports
        self._pending_new_ports = 0
        t_capture = int(data.get("t_capture_ms", self._last_rx_wall_ms or now_ms))
        rx_bps = max(0.0, float(data.get("rx_bytes_per_sec", 0.0)))
        tx_bps = max(0.0, float(data.get("tx_bytes_per_sec", 0.0)))
        raw_total = data.get("bytes_per_sec")
        total_bps = max(0.0, float(raw_total)) if raw_total is not None else (rx_bps + tx_bps)
        return NetworkSnapshot(
            timestamp_ms=t_capture,
            monotonic_s=now_s,
            bytes_per_sec=total_bps,
            packets_per_sec=max(0.0, float(data.get("packets_per_sec", 0.0))),
            active_connections=max(0, int(data.get("active_connections", 0))),
            unique_local_ports=max(0, int(data.get("unique_local_ports", 0))),
            syn_like_connections=max(0, int(data.get("syn_like_connections", 0))),
            new_ports=new_ports,
            cpu_percent=cpu_pct,
            rx_bytes_per_sec=rx_bps,
            tx_bytes_per_sec=tx_bps,
        )

    async def stop(self) -> None:
        if self._transport is not None:
            self._transport.close()
            self._transport = None


class ScapySource:
    """Abordagem A profunda (opcional): captura L3/L4 via scapy/Npcap sem DPI."""

    def __init__(self, iface: str | None = None) -> None:
        self.source_name = "scapy"
        self.iface = iface
        self._process = psutil.Process()
        self._process.cpu_percent(interval=None)

        self._lock = threading.Lock()
        self._sniffer = None
        self._tcp_cls = None
        self._udp_cls = None
        self._last_time_s = time.monotonic()
        self._bytes_acc = 0
        self._packets_acc = 0
        self._dst_ports: set[int] = set()
        self._prev_ports: set[int] = set()
        self._syn_count = 0

    async def start(self) -> None:
        from scapy.all import AsyncSniffer, TCP, UDP  # type: ignore[import-not-found]

        self._tcp_cls = TCP
        self._udp_cls = UDP
        self._sniffer = AsyncSniffer(iface=self.iface, prn=self._on_packet, store=False)
        self._sniffer.start()
        self._last_time_s = time.monotonic()

    def _on_packet(self, pkt: object) -> None:
        pkt_len = len(pkt) if hasattr(pkt, "__len__") else 0
        with self._lock:
            self._bytes_acc += pkt_len
            self._packets_acc += 1
            if self._tcp_cls is not None and pkt.haslayer(self._tcp_cls):
                tcp = pkt[self._tcp_cls]
                self._dst_ports.add(int(tcp.dport))
                flags = int(tcp.flags)
                # SYN sem ACK (flag 0x02 sem 0x10) indica tentativa inicial/scan.
                if (flags & 0x02) and not (flags & 0x10):
                    self._syn_count += 1
            elif self._udp_cls is not None and pkt.haslayer(self._udp_cls):
                self._dst_ports.add(int(pkt[self._udp_cls].dport))

    def sample(self) -> NetworkSnapshot:
        now_ms = int(time.time() * 1000)
        now_s = time.monotonic()
        with self._lock:
            dt = max(now_s - self._last_time_s, 1e-6)
            bps = self._bytes_acc / dt
            pps = self._packets_acc / dt
            ports = self._dst_ports
            new_ports = len(ports - self._prev_ports)
            syn_count = self._syn_count

            self._last_time_s = now_s
            self._bytes_acc = 0
            self._packets_acc = 0
            self._prev_ports = ports
            self._dst_ports = set()
            self._syn_count = 0

        return NetworkSnapshot(
            timestamp_ms=now_ms,
            monotonic_s=now_s,
            bytes_per_sec=bps,
            packets_per_sec=pps,
            active_connections=len(ports),
            unique_local_ports=len(ports),
            syn_like_connections=syn_count,
            new_ports=new_ports,
            cpu_percent=round(self._process.cpu_percent(interval=None), 1),
        )

    async def stop(self) -> None:
        if self._sniffer is not None:
            try:
                self._sniffer.stop()
            except Exception:
                pass
            self._sniffer = None


async def start_source_with_fallback(
    mode: str,
    udp_host: str = "127.0.0.1",
    udp_port: int = 9000,
    iface: str | None = None,
) -> TelemetrySource:
    """Inicializa a fonte pedida; se scapy/Npcap falhar, faz fallback automático para psutil."""
    if mode == "udp":
        src = UdpTelemetrySource(host=udp_host, port=udp_port)
        await src.start()
        return src

    if mode == "scapy":
        scapy_src = ScapySource(iface=iface)
        try:
            await scapy_src.start()
            return scapy_src
        except Exception as exc:
            print(f"[AVISO] Scapy indisponível ({exc}); a usar fallback automático para psutil.")
            await scapy_src.stop()
            ps_src = PsutilSource(source_name="psutil-fallback", iface=iface)
            await ps_src.start()
            return ps_src

    ps_src = PsutilSource(iface=iface)
    await ps_src.start()
    return ps_src
