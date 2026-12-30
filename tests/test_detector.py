"""Testes unitários para o detetor determinístico e servidor estático."""

from pathlib import Path

import pytest

from backend.detector import AnomalyDetector, DetectorConfig
from backend.sensor import NetworkSampler, NetworkSnapshot, list_interfaces
from backend.server import build_static_response


def _snap(
    bytes_per_sec: float = 10_000.0,
    packets_per_sec: float = 20.0,
    active_connections: int = 12,
    unique_local_ports: int = 8,
    syn_like_connections: int = 0,
    new_ports: int = 0,
    rx_bytes_per_sec: float = 0.0,
    tx_bytes_per_sec: float = 0.0,
) -> NetworkSnapshot:
    return NetworkSnapshot(
        timestamp_ms=1_700_000_000_000,
        monotonic_s=1.0,
        bytes_per_sec=bytes_per_sec,
        packets_per_sec=packets_per_sec,
        active_connections=active_connections,
        unique_local_ports=unique_local_ports,
        syn_like_connections=syn_like_connections,
        new_ports=new_ports,
        rx_bytes_per_sec=rx_bytes_per_sec,
        tx_bytes_per_sec=tx_bytes_per_sec,
    )


def _warm_normal(detector: AnomalyDetector, samples: int = 10) -> None:
    for _ in range(samples):
        res = detector.evaluate(_snap())
        assert res.state == "NORMAL"


def test_normal_traffic_stays_normal_with_low_severity() -> None:
    detector = AnomalyDetector()
    _warm_normal(detector, samples=12)

    # Mesmo que o total acumulado de portas no Windows suba devagar (1-2 por ciclo),
    # sem rajada súbita deve manter-se NORMAL.
    res = detector.evaluate(
        _snap(bytes_per_sec=14_000.0, packets_per_sec=25.0, unique_local_ports=105, new_ports=1)
    )
    assert res.state == "NORMAL"
    assert res.anomaly_type == "NONE"
    assert 0.0 <= res.severity < 0.25


def test_traffic_spike_triggers_anomaly_and_recovers() -> None:
    detector = AnomalyDetector(DetectorConfig(decay_factor=0.5))
    _warm_normal(detector, samples=10)

    spike = detector.evaluate(_snap(bytes_per_sec=900_000.0, packets_per_sec=800.0))
    assert spike.state == "ANOMALY"
    assert spike.anomaly_type == "TRAFFIC_SPIKE"
    assert spike.severity >= 0.40

    final = spike
    for _ in range(8):
        final = detector.evaluate(_snap())
    assert final.state == "NORMAL"
    assert final.anomaly_type == "NONE"


def test_port_scan_triggers_and_recovers_without_getting_stuck() -> None:
    detector = AnomalyDetector(DetectorConfig(decay_factor=0.5))
    _warm_normal(detector, samples=10)

    scan = detector.evaluate(_snap(unique_local_ports=120, new_ports=16, syn_like_connections=8))
    assert scan.state == "ANOMALY"
    assert scan.anomaly_type == "PORT_SCAN"
    assert scan.severity >= 0.45

    # Quando o scan para (new_ports=0, syn=0), mesmo mantendo 120 portas abertas,
    # a janela limpa-se e o estado volta a NORMAL.
    final = scan
    for _ in range(12):
        final = detector.evaluate(_snap(unique_local_ports=120, new_ports=0, syn_like_connections=0))
    assert final.state == "NORMAL"
    assert final.anomaly_type == "NONE"


def test_extreme_flood_triggers_throttled_and_recovers() -> None:
    detector = AnomalyDetector(DetectorConfig(decay_factor=0.5))
    _warm_normal(detector, samples=10)

    flood = detector.evaluate(_snap(bytes_per_sec=20_000_000.0, packets_per_sec=9_000.0))
    assert flood.state == "THROTTLED"
    assert flood.anomaly_type == "FLOOD"
    assert flood.severity == 1.0

    after = detector.evaluate(_snap())
    assert after.state == "ANOMALY"

    final = after
    for _ in range(8):
        final = detector.evaluate(_snap())
    assert final.state == "NORMAL"


def test_static_response_blocks_path_traversal(tmp_path: Path) -> None:
    (tmp_path / "index.html").write_text("<h1>OK</h1>", encoding="utf-8")

    ok = build_static_response("/", frontend_dir=tmp_path)
    assert ok.status_code == 200
    assert b"OK" in ok.body

    forbidden = build_static_response("/../pyproject.toml", frontend_dir=tmp_path)
    assert forbidden.status_code == 403

    missing = build_static_response("/nao-existe.js", frontend_dir=tmp_path)
    assert missing.status_code == 404


def test_direction_distinguishes_rx_tx_and_balanced_spikes() -> None:
    detector = AnomalyDetector()
    _warm_normal(detector, samples=10)

    rx_spike = detector.evaluate(
        _snap(bytes_per_sec=910_000.0, packets_per_sec=700.0, rx_bytes_per_sec=900_000.0, tx_bytes_per_sec=10_000.0)
    )
    assert rx_spike.state == "ANOMALY"
    assert rx_spike.direction == "RX"

    tx_spike = detector.evaluate(
        _snap(bytes_per_sec=910_000.0, packets_per_sec=700.0, rx_bytes_per_sec=10_000.0, tx_bytes_per_sec=900_000.0)
    )
    assert tx_spike.state == "ANOMALY"
    assert tx_spike.direction == "TX"

    balanced = detector.evaluate(
        _snap(bytes_per_sec=1_000_000.0, packets_per_sec=750.0, rx_bytes_per_sec=500_000.0, tx_bytes_per_sec=500_000.0)
    )
    assert balanced.state == "ANOMALY"
    assert balanced.direction == "BALANCED"


def test_list_interfaces_and_invalid_iface_raises() -> None:
    ifaces = list_interfaces()
    assert isinstance(ifaces, list)
    assert len(ifaces) > 0

    with pytest.raises(ValueError, match="não encontrada"):
        NetworkSampler(iface="interface-inexistente-xyz")
