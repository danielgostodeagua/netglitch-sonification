"""Testes para as fontes de telemetria UDP (Abordagem B) e fallback de Scapy."""

import asyncio
import json
import socket

from backend.detector import AnomalyDetector
from backend.sources import PsutilSource, UdpTelemetrySource, start_source_with_fallback


def test_udp_source_receives_external_telemetry_and_expires_when_stale() -> None:
    async def scenario() -> None:
        source = UdpTelemetrySource(host="127.0.0.1", port=0, stale_after_s=0.2)
        await source.start()
        try:
            sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                # Pacote inválido não pode derrubar o recetor.
                sender.sendto(b"{not-json", ("127.0.0.1", source.bound_port))

                # Pacote válido simulando telemetria externa (ex.: ESP32) com RX/TX.
                msg = json.dumps(
                    {
                        "rx_bytes_per_sec": 850_000.0,
                        "tx_bytes_per_sec": 100_000.0,
                        "packets_per_sec": 820.0,
                        "active_connections": 25,
                        "unique_local_ports": 18,
                        "new_ports": 14,
                        "syn_like_connections": 7,
                    }
                ).encode("utf-8")
                sender.sendto(msg, ("127.0.0.1", source.bound_port))
                await asyncio.sleep(0.05)

                snap = source.sample()
                assert snap.bytes_per_sec == 950_000.0
                assert snap.rx_bytes_per_sec == 850_000.0
                assert snap.tx_bytes_per_sec == 100_000.0
                assert snap.packets_per_sec == 820.0
                assert snap.new_ports == 14
                assert snap.syn_like_connections == 7

                detector = AnomalyDetector()
                res = detector.evaluate(snap)
                assert res.state == "ANOMALY"

                # Sem novos pacotes UDP após stale_after_s, regressa a zeros.
                await asyncio.sleep(0.25)
                idle_snap = source.sample()
                assert idle_snap.bytes_per_sec == 0.0
                assert idle_snap.new_ports == 0
            finally:
                sender.close()
        finally:
            await source.stop()

    asyncio.run(scenario())


def test_scapy_mode_falls_back_cleanly_when_unavailable() -> None:
    async def scenario() -> None:
        src = await start_source_with_fallback("scapy")
        try:
            assert src.source_name in ("scapy", "psutil-fallback")
            if isinstance(src, PsutilSource):
                snap = src.sample()
                assert snap.bytes_per_sec >= 0.0
        finally:
            await src.stop()

    asyncio.run(scenario())
