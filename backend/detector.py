"""Classificador determinístico de anomalias de rede (sem IA)."""

from collections import deque
from dataclasses import dataclass
import math
from statistics import fmean

from backend.ids import classify_ids_alert, shannon_entropy
from backend.sensor import NetworkSnapshot


@dataclass(frozen=True, slots=True)
class DetectorConfig:
    """Limiares determinísticos para baseline móvel, picos, port scans e flood."""

    window_size: int = 30
    min_baseline_samples: int = 8
    port_rate_window: int = 10
    spike_ratio: float = 3.0
    z_score_threshold: float = 3.0
    min_spike_bytes_per_sec: float = 400_000.0
    min_spike_packets_per_sec: float = 450.0
    new_ports_tick_threshold: int = 12
    new_ports_window_threshold: int = 18
    syn_surge_threshold: int = 6
    entropy_min_events: int = 14
    entropy_threshold_bits: float = 3.6
    flood_bytes_per_sec: float = 15_000_000.0
    flood_packets_per_sec: float = 5_000.0
    decay_factor: float = 0.80
    anomaly_enter_severity: float = 0.35
    anomaly_exit_severity: float = 0.15


@dataclass(frozen=True, slots=True)
class DetectorResult:
    """Resultado determinístico da avaliação de um snapshot de rede."""

    state: str
    anomaly_type: str
    severity: float
    baseline_bytes_per_sec: float
    baseline_packets_per_sec: float
    direction: str = "NONE"
    baseline_rx_bytes_per_sec: float = 0.0
    baseline_tx_bytes_per_sec: float = 0.0
    source_ip: str = ""
    canary_ports_hit: tuple[int, ...] = ()
    port_entropy: float = 0.0
    ids_rule: str = "NONE"
    ids_reason: str = ""


class AnomalyDetector:
    """Analisa snapshots em janela deslizante com z-score, entropia e histerese."""

    def __init__(self, config: DetectorConfig | None = None) -> None:
        self.cfg = config or DetectorConfig()
        self._bytes_window: deque[float] = deque(maxlen=self.cfg.window_size)
        self._rx_window: deque[float] = deque(maxlen=self.cfg.window_size)
        self._tx_window: deque[float] = deque(maxlen=self.cfg.window_size)
        self._packets_window: deque[float] = deque(maxlen=self.cfg.window_size)
        self._new_ports_window: deque[int] = deque(maxlen=self.cfg.port_rate_window)
        self._entropy_ports_window: deque[tuple[int, ...]] = deque(maxlen=self.cfg.port_rate_window)
        self._severity = 0.0
        self._state = "NORMAL"
        self._last_anomaly_type = "NONE"
        self._last_direction = "NONE"
        self._last_source_ip = ""
        self._last_canary_ports: tuple[int, ...] = ()
        self._last_ids_rule = "NONE"
        self._last_ids_reason = ""

    def evaluate(self, snap: NetworkSnapshot) -> DetectorResult:
        """Classifica o snapshot atual e atualiza severidade e baseline."""
        base_bps, std_bps = _mean_std(self._bytes_window)
        base_rx, _ = _mean_std(self._rx_window)
        base_tx, _ = _mean_std(self._tx_window)
        base_pps, std_pps = _mean_std(self._packets_window)

        self._new_ports_window.append(snap.new_ports)
        self._entropy_ports_window.append(snap.new_port_ids + snap.canary_ports_hit)
        flat_ports = [p for batch in self._entropy_ports_window for p in batch]
        port_entropy = shannon_entropy(flat_ports)
        entropy_hit = (
            len(flat_ports) >= self.cfg.entropy_min_events
            and port_entropy >= self.cfg.entropy_threshold_bits
        )

        is_flood = (
            snap.bytes_per_sec >= self.cfg.flood_bytes_per_sec
            or snap.packets_per_sec >= self.cfg.flood_packets_per_sec
        )

        spike_score = self._compute_spike_score(snap, base_bps, std_bps, base_pps, std_pps)
        port_score = self._compute_port_score(snap, port_entropy, entropy_hit)
        canary_score = min(1.0, 0.75 + 0.08 * (snap.canary_hits - 1)) if snap.canary_hits > 0 else 0.0
        instant_score = min(1.0, max(spike_score, port_score, canary_score, 1.0 if is_flood else 0.0))

        # Decaimento suave ao regressar ao normal; subida imediata em anomalia.
        if instant_score >= self._severity:
            self._severity = instant_score
        else:
            self._severity = max(instant_score, self._severity * self.cfg.decay_factor)
            if self._severity < 0.01:
                self._severity = 0.0

        anomaly_type = _classify_anomaly_type(spike_score, port_score, is_flood, snap.canary_hits)
        if anomaly_type != "NONE":
            self._last_anomaly_type = anomaly_type
            if snap.source_ip:
                self._last_source_ip = snap.source_ip
            if snap.canary_ports_hit:
                self._last_canary_ports = snap.canary_ports_hit
            if anomaly_type in ("TRAFFIC_SPIKE", "COMBINED", "FLOOD"):
                self._last_direction = _classify_direction(snap.rx_bytes_per_sec, snap.tx_bytes_per_sec)
            else:
                self._last_direction = "NONE"

        if is_flood:
            self._state = "THROTTLED"
        elif self._severity >= self.cfg.anomaly_enter_severity:
            self._state = "ANOMALY"
        elif self._state in ("ANOMALY", "THROTTLED") and self._severity <= self.cfg.anomaly_exit_severity:
            self._state = "NORMAL"
            self._last_anomaly_type = "NONE"
            self._last_direction = "NONE"
            self._last_source_ip = ""
            self._last_canary_ports = ()
            self._last_ids_rule = "NONE"
            self._last_ids_reason = ""
        elif self._state == "THROTTLED" and not is_flood:
            self._state = "ANOMALY"

        if anomaly_type != "NONE":
            alert = classify_ids_alert(
                state=self._state,
                anomaly_type=self._last_anomaly_type,
                direction=self._last_direction,
                canary_ports_hit=self._last_canary_ports,
                source_ip=self._last_source_ip,
                port_entropy=port_entropy,
                entropy_hit=entropy_hit,
                bytes_per_sec=snap.bytes_per_sec,
                rx_bytes_per_sec=snap.rx_bytes_per_sec,
                tx_bytes_per_sec=snap.tx_bytes_per_sec,
                new_ports=snap.new_ports,
                syn_like_connections=snap.syn_like_connections,
            )
            self._last_ids_rule = alert.rule
            self._last_ids_reason = alert.reason

        # Só alimenta o baseline de tráfego em estado NORMAL.
        if self._state == "NORMAL":
            self._bytes_window.append(snap.bytes_per_sec)
            self._rx_window.append(snap.rx_bytes_per_sec)
            self._tx_window.append(snap.tx_bytes_per_sec)
            self._packets_window.append(snap.packets_per_sec)

        return DetectorResult(
            state=self._state,
            anomaly_type=self._last_anomaly_type if self._state != "NORMAL" else "NONE",
            severity=round(self._severity, 4),
            baseline_bytes_per_sec=round(base_bps, 2),
            baseline_packets_per_sec=round(base_pps, 2),
            direction=self._last_direction if self._state != "NORMAL" else "NONE",
            baseline_rx_bytes_per_sec=round(base_rx, 2),
            baseline_tx_bytes_per_sec=round(base_tx, 2),
            source_ip=self._last_source_ip if self._state != "NORMAL" else "",
            canary_ports_hit=self._last_canary_ports if self._state != "NORMAL" else (),
            port_entropy=round(port_entropy, 2),
            ids_rule=self._last_ids_rule if self._state != "NORMAL" else "NONE",
            ids_reason=self._last_ids_reason if self._state != "NORMAL" else "",
        )

    def _compute_spike_score(
        self,
        snap: NetworkSnapshot,
        base_bps: float,
        std_bps: float,
        base_pps: float,
        std_pps: float,
    ) -> float:
        warm = len(self._bytes_window) >= self.cfg.min_baseline_samples
        bytes_high = snap.bytes_per_sec >= self.cfg.min_spike_bytes_per_sec
        packets_high = snap.packets_per_sec >= self.cfg.min_spike_packets_per_sec

        if not warm:
            if bytes_high or packets_high:
                ratio_b = snap.bytes_per_sec / self.cfg.min_spike_bytes_per_sec
                ratio_p = snap.packets_per_sec / self.cfg.min_spike_packets_per_sec
                return min(1.0, 0.35 + 0.25 * max(ratio_b, ratio_p))
            return min(0.25, snap.bytes_per_sec / max(self.cfg.min_spike_bytes_per_sec, 1.0) * 0.25)

        bps_ratio = snap.bytes_per_sec / max(base_bps, 1024.0)
        pps_ratio = snap.packets_per_sec / max(base_pps, 10.0)
        z_bps = (snap.bytes_per_sec - base_bps) / max(std_bps, 1024.0)
        z_pps = (snap.packets_per_sec - base_pps) / max(std_pps, 10.0)

        ratio_hit = (bps_ratio >= self.cfg.spike_ratio and bytes_high) or (
            pps_ratio >= self.cfg.spike_ratio and packets_high
        )
        z_hit = (z_bps >= self.cfg.z_score_threshold and bytes_high) or (
            z_pps >= self.cfg.z_score_threshold and packets_high
        )

        if ratio_hit or z_hit:
            excess = max(
                bps_ratio / self.cfg.spike_ratio,
                pps_ratio / self.cfg.spike_ratio,
                z_bps / self.cfg.z_score_threshold,
                z_pps / self.cfg.z_score_threshold,
            )
            return min(1.0, 0.40 + 0.30 * (excess - 1.0))

        subtle = max(
            snap.bytes_per_sec / self.cfg.min_spike_bytes_per_sec,
            snap.packets_per_sec / self.cfg.min_spike_packets_per_sec,
        )
        return min(0.25, subtle * 0.25)

    def _compute_port_score(
        self,
        snap: NetworkSnapshot,
        port_entropy: float = 0.0,
        entropy_hit: bool = False,
    ) -> float:
        recent_new_ports = sum(self._new_ports_window)
        scores: list[float] = [0.0]

        if snap.new_ports >= self.cfg.new_ports_tick_threshold:
            scores.append(min(1.0, 0.45 + 0.04 * (snap.new_ports - self.cfg.new_ports_tick_threshold)))

        if recent_new_ports >= self.cfg.new_ports_window_threshold:
            scores.append(min(1.0, 0.40 + 0.03 * (recent_new_ports - self.cfg.new_ports_window_threshold)))

        if snap.syn_like_connections >= self.cfg.syn_surge_threshold:
            scores.append(min(1.0, 0.45 + 0.05 * (snap.syn_like_connections - self.cfg.syn_surge_threshold)))

        if entropy_hit:
            scores.append(min(1.0, 0.45 + 0.15 * (port_entropy - self.cfg.entropy_threshold_bits)))

        return max(scores)


def _mean_std(values: deque[float]) -> tuple[float, float]:
    if not values:
        return 0.0, 0.0
    mean = fmean(values)
    variance = sum((v - mean) ** 2 for v in values) / len(values)
    return mean, math.sqrt(variance)


def _classify_anomaly_type(spike_score: float, port_score: float, is_flood: bool, canary_hits: int = 0) -> str:
    if is_flood:
        return "FLOOD"
    if canary_hits > 0:
        return "CANARY_HIT"
    has_spike = spike_score >= 0.35
    has_scan = port_score >= 0.35
    if has_spike and has_scan:
        return "COMBINED"
    if has_scan:
        return "PORT_SCAN"
    if has_spike:
        return "TRAFFIC_SPIKE"
    return "NONE"


def _classify_direction(rx_bps: float, tx_bps: float) -> str:
    if rx_bps <= 0.0 and tx_bps <= 0.0:
        return "NONE"
    if tx_bps >= rx_bps * 1.8:
        return "TX"
    if rx_bps >= tx_bps * 1.8:
        return "RX"
    return "BALANCED"
