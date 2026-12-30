"""Testes para as portas canário (honeypot passivo) e deteção de IP de origem."""

import asyncio

from backend.canary import CanaryMonitor
from backend.detector import AnomalyDetector, DetectorConfig
from backend.sensor import NetworkSnapshot


def test_canary_monitor_records_hit_without_sending_data() -> None:
    async def scenario() -> None:
        monitor = CanaryMonitor(host="127.0.0.1", ports=(0,))
        active = await monitor.start()
        try:
            assert len(active) == 1
            port = active[0]

            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            data = await asyncio.wait_for(reader.read(64), timeout=1.0)
            writer.close()
            await writer.wait_closed()

            # Estritamente passivo: servidor canário fecha sem devolver payload.
            assert data == b""

            hits = monitor.drain_hits()
            assert len(hits) == 1
            assert hits[0].src_ip == "127.0.0.1"
            assert hits[0].port == port

            # Drenagem seguinte fica vazia.
            assert monitor.drain_hits() == []
        finally:
            await monitor.stop()

    asyncio.run(scenario())


def test_canary_hit_triggers_anomaly_with_source_ip_and_recovers() -> None:
    detector = AnomalyDetector(DetectorConfig(decay_factor=0.5))
    hit_snap = NetworkSnapshot(
        timestamp_ms=1_700_000_000_000,
        monotonic_s=1.0,
        bytes_per_sec=1_000.0,
        packets_per_sec=2.0,
        active_connections=10,
        unique_local_ports=8,
        syn_like_connections=0,
        canary_hits=1,
        canary_ports_hit=(2222,),
        source_ip="192.168.1.45",
    )
    res = detector.evaluate(hit_snap)
    assert res.state == "ANOMALY"
    assert res.anomaly_type == "CANARY_HIT"
    assert res.source_ip == "192.168.1.45"
    assert res.canary_ports_hit == (2222,)
    assert res.severity >= 0.75

    idle = NetworkSnapshot(
        timestamp_ms=1_700_000_000_200,
        monotonic_s=1.2,
        bytes_per_sec=1_000.0,
        packets_per_sec=2.0,
        active_connections=10,
        unique_local_ports=8,
        syn_like_connections=0,
    )
    final = res
    for _ in range(8):
        final = detector.evaluate(idle)
    assert final.state == "NORMAL"
    assert final.source_ip == ""
    assert final.canary_ports_hit == ()
