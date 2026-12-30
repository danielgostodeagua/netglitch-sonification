"""Módulo determinístico Mini-IDS: assinaturas explicáveis e Entropia de Shannon."""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
import math


@dataclass(frozen=True, slots=True)
class IdsAlert:
    """Assinatura determinística que justifica um estado de anomalia."""

    rule: str
    reason: str


def shannon_entropy(items: Sequence[int]) -> float:
    """Calcula a Entropia de Shannon em bits sobre uma sequência de identificadores (ex.: portas)."""
    total = len(items)
    if total == 0:
        return 0.0
    counts = Counter(items)
    entropy = 0.0
    for count in counts.values():
        p = count / total
        entropy -= p * math.log2(p)
    return entropy


def classify_ids_alert(
    *,
    state: str,
    anomaly_type: str,
    direction: str,
    canary_ports_hit: tuple[int, ...],
    source_ip: str,
    port_entropy: float,
    entropy_hit: bool,
    bytes_per_sec: float,
    rx_bytes_per_sec: float,
    tx_bytes_per_sec: float,
    new_ports: int,
    syn_like_connections: int,
) -> IdsAlert:
    """Produz uma regra e descrição legível estilo Mini-IDS sem usar IA."""
    if state == "NORMAL":
        return IdsAlert(rule="NONE", reason="")

    if state == "THROTTLED" or anomaly_type == "FLOOD":
        dir_txt = f" ({direction})" if direction in ("RX", "TX") else ""
        return IdsAlert(
            rule="IDS-FLOOD",
            reason=f"Rajada extrema de tráfego{dir_txt}; throttling ativo",
        )

    if anomaly_type == "CANARY_HIT" and canary_ports_hit:
        ports_txt = ", ".join(str(p) for p in canary_ports_hit)
        src_txt = f" por {source_ip}" if source_ip else ""
        return IdsAlert(
            rule="IDS-CANARY",
            reason=f"Porta canário {ports_txt} sondada{src_txt}",
        )

    if anomaly_type in ("TRAFFIC_SPIKE", "COMBINED") and direction == "TX":
        return IdsAlert(
            rule="IDS-TX",
            reason=f"Pico de saída TX ({tx_bytes_per_sec / 1024:.0f} KB/s); possível upload anómalo",
        )

    if anomaly_type in ("TRAFFIC_SPIKE", "COMBINED") and direction == "RX":
        return IdsAlert(
            rule="IDS-RX",
            reason=f"Pico de entrada RX ({rx_bytes_per_sec / 1024:.0f} KB/s)",
        )

    if entropy_hit:
        return IdsAlert(
            rule="IDS-ENTROPY",
            reason=f"Dispersão/entropia elevada de portas ({port_entropy:.2f} bits)",
        )

    if anomaly_type in ("PORT_SCAN", "COMBINED"):
        src_txt = f" · origem {source_ip}" if source_ip else ""
        return IdsAlert(
            rule="IDS-SCAN",
            reason=f"Sondagem multi-porta (novas={new_ports}, SYN={syn_like_connections}){src_txt}",
        )

    total_bps = bytes_per_sec if bytes_per_sec > 0 else (rx_bytes_per_sec + tx_bytes_per_sec)
    return IdsAlert(
        rule="IDS-SPIKE",
        reason=f"Pico de tráfego ({total_bps / 1024:.0f} KB/s)",
    )
