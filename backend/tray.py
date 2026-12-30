"""Ícone de bandeja do sistema (system tray) leve com indicador luminoso e alertas."""

from collections.abc import Callable
import threading
import time

from PIL import Image, ImageDraw
import pystray

from backend.detector import DetectorResult
from backend.sensor import NetworkSnapshot

STATE_COLORS: dict[str, tuple[str, str]] = {
    "NORMAL": ("#36b368", "#2a2a2a"),
    "ANOMALY": ("#ff2a1f", "#ff2a1f"),
    "THROTTLED": ("#d97706", "#d97706"),
    "PAUSED": ("#6e6e6e", "#262626"),
}


def build_tray_icon_image(state: str, size: int = 64) -> Image.Image:
    """Gera em memória um ícone quadrado escuro com indicador central colorido."""
    core_color, border_color = STATE_COLORS.get(state, STATE_COLORS["PAUSED"])
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Caixa exterior escura de cantos retos.
    draw.rectangle((2, 2, size - 3, size - 3), fill="#0a0a0a", outline=border_color, width=3)

    # Luz central de estado.
    pad = size // 4
    draw.rectangle((pad, pad, size - 1 - pad, size - 1 - pad), fill=core_color)
    return img


def format_tray_tooltip(state: str, rx_bps: float = 0.0, tx_bps: float = 0.0, ids_rule: str = "NONE") -> str:
    """Formata tooltip respeitando o limite de 127 caracteres da API Win32."""
    rx_kb = rx_bps / 1024.0
    tx_kb = tx_bps / 1024.0
    rule_part = f" | {ids_rule}" if ids_rule and ids_rule != "NONE" else ""
    text = f"NetGlitch [{state}]{rule_part} | RX {rx_kb:.0f} KB/s TX {tx_kb:.0f} KB/s"
    return text[:120]


class TrayController:
    """Controla o ícone na barra de tarefas, notificações com cooldown e menu rápido."""

    def __init__(
        self,
        open_ui_callback: Callable[[], None],
        quit_callback: Callable[[], None],
        notify_cooldown_s: float = 8.0,
    ) -> None:
        self._open_ui = open_ui_callback
        self._quit = quit_callback
        self.notify_cooldown_s = notify_cooldown_s

        self._lock = threading.Lock()
        self.paused = False
        self.notifications_enabled = True
        self.current_state = "NORMAL"
        self.last_alert_text = "Nenhum alerta registado"

        self._last_notified_rule = "NONE"
        self._last_notify_s = 0.0
        self._applied_icon_state = "NORMAL"
        self._icons = {state: build_tray_icon_image(state) for state in STATE_COLORS}
        self._icon: pystray.Icon | None = None

    def should_notify(self, result: DetectorResult, now_s: float) -> bool:
        """Decide deterministicamente se deve emitir notificação nativa."""
        if not self.notifications_enabled or self.paused:
            return False
        if result.state not in ("ANOMALY", "THROTTLED"):
            self._last_notified_rule = "NONE"
            return False

        is_new_rule = result.ids_rule != self._last_notified_rule
        cooldown_elapsed = (now_s - self._last_notify_s) >= self.notify_cooldown_s
        if is_new_rule and (cooldown_elapsed or result.ids_rule == "IDS-CANARY"):
            self._last_notified_rule = result.ids_rule
            self._last_notify_s = now_s
            return True
        return False

    def on_telemetry(self, snap: NetworkSnapshot, result: DetectorResult) -> None:
        """Atualiza cor do ícone, tooltip e dispara notificação quando necessário."""
        with self._lock:
            if self.paused:
                return
            self.current_state = result.state
            if result.state in ("ANOMALY", "THROTTLED"):
                detail = result.ids_reason or result.anomaly_type
                self.last_alert_text = f"[{result.ids_rule}] {detail}"[:72]

        icon = self._icon
        if icon is None or not getattr(icon, "visible", False):
            return

        try:
            if result.state != self._applied_icon_state:
                icon.icon = self._icons.get(result.state, self._icons["NORMAL"])
                self._applied_icon_state = result.state

            icon.title = format_tray_tooltip(
                result.state,
                rx_bps=snap.rx_bytes_per_sec,
                tx_bps=snap.tx_bytes_per_sec,
                ids_rule=result.ids_rule,
            )
        except Exception:
            return

        if self.should_notify(result, time.monotonic()):
            title = f"NetGlitch · {result.ids_rule}"
            body = result.ids_reason or f"Estado {result.state} detetado ({int(result.severity * 100)}%)"
            try:
                icon.notify(body[:200], title[:60])
            except Exception:
                pass

    def _toggle_pause(self, icon: pystray.Icon, _item: pystray.MenuItem) -> None:
        with self._lock:
            self.paused = not self.paused
            target_state = "PAUSED" if self.paused else "NORMAL"
            self.current_state = target_state
            self._applied_icon_state = target_state
        icon.icon = self._icons[target_state]
        icon.title = format_tray_tooltip(target_state)
        icon.update_menu()

    def _toggle_notifications(self, icon: pystray.Icon, _item: pystray.MenuItem) -> None:
        with self._lock:
            self.notifications_enabled = not self.notifications_enabled
        icon.update_menu()

    def _handle_open(self, _icon: pystray.Icon, _item: pystray.MenuItem) -> None:
        self._open_ui()

    def _handle_quit(self, icon: pystray.Icon, _item: pystray.MenuItem) -> None:
        self._quit()
        icon.stop()

    def build_icon(self) -> pystray.Icon:
        menu = pystray.Menu(
            pystray.MenuItem("Abrir Painel", self._handle_open, default=True),
            pystray.MenuItem(
                lambda _item: f"Estado: {self.current_state}",
                None,
                enabled=False,
            ),
            pystray.MenuItem(
                lambda _item: f"Último: {self.last_alert_text}",
                None,
                enabled=False,
            ),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(
                "Notificações de Alerta",
                self._toggle_notifications,
                checked=lambda _item: self.notifications_enabled,
            ),
            pystray.MenuItem(
                "Pausar Monitorização",
                self._toggle_pause,
                checked=lambda _item: self.paused,
            ),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Sair", self._handle_quit),
        )
        self._icon = pystray.Icon(
            "NetGlitch",
            icon=self._icons["NORMAL"],
            title=format_tray_tooltip("NORMAL"),
            menu=menu,
        )
        return self._icon

    def run(self) -> None:
        icon = self.build_icon()
        icon.run()

    def stop(self) -> None:
        if self._icon is not None:
            self._icon.stop()
