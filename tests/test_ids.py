"""Testes unitários para o módulo Mini-IDS e Entropia de Shannon."""

import math

from backend.detector import AnomalyDetector, DetectorConfig
from backend.ids import shannon_entropy
from backend.sensor import NetworkSnapshot


def test_shannon_entropy_math() -> None:
    assert shannon_entropy([]) == 0.0
    assert shannon_entropy([443, 443, 443, 443]) == 0.0
    assert math.isclose(shannon_entropy([80, 443]), 1.0)
    assert math.isclose(shannon_entropy(list(range(1000, 1016))), 4.0)


def test_ids_rules_for_canary_tx_rx_and_flood() -> None:
    detector = AnomalyDetector(DetectorConfig(decay_factor=0.5))

    canary = detector.evaluate(
        NetworkSnapshot(
            timestamp_ms=1000,
            monotonic_s=1.0,
            bytes_per_sec=1000.0,
            packets_per_sec=2.0,
            active_connections=10,
            unique_local_ports=8,
            syn_like_connections=0,
            canary_hits=1,
            canary_ports_hit=(2222,),
            source_ip="192.168.1.99",
        )
    )
    assert canary.ids_rule == "IDS-CANARY"
    assert "2222" in canary.ids_reason
    assert "192.168.1.99" in canary.ids_reason

    for _ in range(8):
        detector.evaluate(
            NetworkSnapshot(
                timestamp_ms=1200,
                monotonic_s=1.2,
                bytes_per_sec=1000.0,
                packets_per_sec=2.0,
                active_connections=10,
                unique_local_ports=8,
                syn_like_connections=0,
            )
        )

    tx = detector.evaluate(
        NetworkSnapshot(
            timestamp_ms=2000,
            monotonic_s=2.0,
            bytes_per_sec=910_000.0,
            packets_per_sec=700.0,
            active_connections=15,
            unique_local_ports=10,
            syn_like_connections=0,
            rx_bytes_per_sec=10_000.0,
            tx_bytes_per_sec=900_000.0,
        )
    )
    assert tx.ids_rule == "IDS-TX"
    assert "TX" in tx.ids_reason

    flood = detector.evaluate(
        NetworkSnapshot(
            timestamp_ms=2200,
            monotonic_s=2.2,
            bytes_per_sec=20_000_000.0,
            packets_per_sec=8_000.0,
            active_connections=20,
            unique_local_ports=10,
            syn_like_connections=0,
            rx_bytes_per_sec=19_000_000.0,
            tx_bytes_per_sec=1_000_000.0,
        )
    )
    assert flood.state == "THROTTLED"
    assert flood.ids_rule == "IDS-FLOOD"


def test_entropy_rule_detects_distributed_port_probe_and_recovers() -> None:
    detector = AnomalyDetector(
        DetectorConfig(
            decay_factor=0.5,
            new_ports_tick_threshold=99,
            new_ports_window_threshold=99,
            entropy_min_events=14,
            entropy_threshold_bits=3.6,
        )
    )
    # Envia 16 portas distintas espalhadas por 2 ticks (abaixo dos limiares simples de contagem).
    r1 = detector.evaluate(
        NetworkSnapshot(
            timestamp_ms=1000,
            monotonic_s=1.0,
            bytes_per_sec=1000.0,
            packets_per_sec=10.0,
            active_connections=20,
            unique_local_ports=20,
            syn_like_connections=0,
            new_ports=8,
            new_port_ids=tuple(range(5000, 5008)),
        )
    )
    assert r1.state == "NORMAL"

    r2 = detector.evaluate(
        NetworkSnapshot(
            timestamp_ms=1150,
            monotonic_s=1.15,
            bytes_per_sec=1000.0,
            packets_per_sec=10.0,
            active_connections=28,
            unique_local_ports=28,
            syn_like_connections=0,
            new_ports=8,
            new_port_ids=tuple(range(5008, 5016)),
        )
    )
    assert r2.state == "ANOMALY"
    assert r2.port_entropy >= 3.9
    assert r2.ids_rule == "IDS-ENTROPY"

    # Após a janela de entropia esvaziar, recupera para NORMAL sem assinatura IDS.
    final = r2
    for _ in range(14):
        final = detector.evaluate(
            NetworkSnapshot(
                timestamp_ms=2000,
                monotonic_s=2.0,
                bytes_per_sec=1000.0,
                packets_per_sec=2.0,
                active_connections=10,
                unique_local_ports=10,
                syn_like_connections=0,
            )
        )
    assert final.state == "NORMAL"
    assert final.ids_rule == "NONE"
    assert final.ids_reason == ""
