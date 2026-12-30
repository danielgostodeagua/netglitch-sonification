"""Testes unitários para o módulo de bandeja do sistema (system tray)."""

from backend.detector import DetectorResult
from backend.sensor import NetworkSnapshot
from backend.tray import TrayController, build_tray_icon_image, format_tray_tooltip


def _res(state: str = "NORMAL", ids_rule: str = "NONE", reason: str = "") -> DetectorResult:
    return DetectorResult(
        state=state,
        anomaly_type="NONE" if state == "NORMAL" else "TRAFFIC_SPIKE",
        severity=0.0 if state == "NORMAL" else 0.8,
        baseline_bytes_per_sec=1000.0,
        baseline_packets_per_sec=10.0,
        ids_rule=ids_rule,
        ids_reason=reason,
    )


def test_tray_icon_colors_differ_by_state() -> None:
    normal_img = build_tray_icon_image("NORMAL", size=64)
    anomaly_img = build_tray_icon_image("ANOMALY", size=64)
    throttled_img = build_tray_icon_image("THROTTLED", size=64)

    assert normal_img.size == (64, 64)
    # Píxel central muda de verde (NORMAL) para vermelho (ANOMALY) e âmbar (THROTTLED).
    c_norm = normal_img.getpixel((32, 32))
    c_anom = anomaly_img.getpixel((32, 32))
    c_throt = throttled_img.getpixel((32, 32))
    assert c_norm != c_anom
    assert c_anom != c_throt
    assert c_norm[1] > c_norm[0]  # Verde dominante em NORMAL
    assert c_anom[0] > c_anom[1]  # Vermelho dominante em ANOMALY


def test_tooltip_respects_win32_length_limit() -> None:
    tip = format_tray_tooltip("ANOMALY", rx_bps=12_500_000, tx_bps=3_400_000, ids_rule="IDS-CANARY" * 15)
    assert len(tip) <= 120
    assert "NetGlitch [ANOMALY]" in tip


def test_notification_cooldown_and_canary_priority() -> None:
    ctrl = TrayController(open_ui_callback=lambda: None, quit_callback=lambda: None, notify_cooldown_s=10.0)

    # Primeiro alerta IDS-TX notifica.
    assert ctrl.should_notify(_res("ANOMALY", "IDS-TX", "Pico TX"), now_s=20.0) is True
    # Repetição imediata da mesma regra não faz spam.
    assert ctrl.should_notify(_res("ANOMALY", "IDS-TX", "Pico TX"), now_s=21.0) is False

    # Volta a NORMAL e dispara outro IDS-TX dentro do cooldown -> bloqueado pelo cooldown.
    assert ctrl.should_notify(_res("NORMAL"), now_s=22.0) is False
    assert ctrl.should_notify(_res("ANOMALY", "IDS-TX", "Pico TX"), now_s=25.0) is False

    # IDS-CANARY fura o cooldown por ser tentativa direta em porta de engodo.
    assert ctrl.should_notify(_res("ANOMALY", "IDS-CANARY", "Porta 2222"), now_s=26.0) is True

    # Pausa suprime notificações.
    ctrl.paused = True
    assert ctrl.should_notify(_res("ANOMALY", "IDS-CANARY", "Porta 2323"), now_s=50.0) is False


def test_on_telemetry_updates_summary_and_builds_menu() -> None:
    ctrl = TrayController(open_ui_callback=lambda: None, quit_callback=lambda: None)
    icon = ctrl.build_icon()
    assert icon is not None

    snap = NetworkSnapshot(
        timestamp_ms=1000,
        monotonic_s=1.0,
        bytes_per_sec=500_000.0,
        packets_per_sec=500.0,
        active_connections=20,
        unique_local_ports=12,
        syn_like_connections=0,
    )
    ctrl.on_telemetry(snap, _res("ANOMALY", "IDS-CANARY", "Porta canário 2222 sondada por 127.0.0.1"))
    assert ctrl.current_state == "ANOMALY"
    assert "IDS-CANARY" in ctrl.last_alert_text
