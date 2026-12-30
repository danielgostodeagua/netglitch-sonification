# Arquitetura do NetGlitch

O **NetGlitch** é um protótipo determinístico de sonificação passiva de rede local e visualização reativa de anomalias em tempo real. Não usa modelos de Inteligência Artificial, não faz inspeção de conteúdo cifrado (DPI) e não altera regras de firewall (IPS).

## Diagrama de Arquitetura

```mermaid
flowchart LR
    subgraph Fontes["Recolha passiva (Backend Python)"]
        PS["PsutilSource (RX/TX e --iface)"]
        UDP["UdpTelemetrySource (Abordagem B / ESP32)"]
        SC["ScapySource (Opcional L3/L4 com fallback)"]
        CN["CanaryMonitor (Portas TCP 2222, 2323, 3389, 4444, 8081)"]
    end

    subgraph Analise["Análise determinística"]
        DET["AnomalyDetector (Média móvel, Z-Score, histerese)"]
        IDS["Mini-IDS + Entropia de Shannon (backend/ids.py)"]
    end

    subgraph Transporte["Servidor único (Porta 8000)"]
        HUB["TelemetryHub (HTTP estático + WebSocket /ws + throttling)"]
    end

    subgraph Browser["Motor audiovisual e painel (Frontend)"]
        AUD["AudioEngine (Web Audio API, acordes, timbres IDS, FFT)"]
        VIS["VisualEngine (WebGL2 ping-pong FBO datamosh)"]
        HUD["Painel técnico (Gráfico RX/TX, histórico, CSV/JSON)"]
    end

    PS --> DET
    UDP --> DET
    SC --> DET
    CN --> DET
    DET <--> IDS
    DET --> HUB
    HUB -- "JSON telemetria (150 ms / throttled 300 ms)" --> AUD
    HUB --> VIS
    HUB --> HUD
    AUD -- "Bandas FFT (graves, médios, agudos)" --> VIS
    AUD -- "FFT + acorde atual" --> HUD
```

## Componentes Principais

### 1. Recolha de métricas e portas canário (`backend/sensor.py`, `backend/sources.py`, `backend/canary.py`)
- **Protocolo comum `TelemetrySource`:** permite trocar entre captura local com `psutil`, receção externa de datagramas JSON por `udp` (preparada para um ESP32) e captura opcional L3/L4 com `scapy` (com *fallback* automático para `psutil` se o Npcap não estiver instalado).
- **Separação `RX` vs `TX`:** mede `rx_bytes_per_sec` e `tx_bytes_per_sec` em separado na interface escolhida (`--iface`), distinguindo picos de entrada (download ou *flood*) de picos de saída (upload).
- **Portas canário passivas (`CanaryMonitor`):** escuta portas TCP sem privilégios de administrador, guarda o IP remoto (`source_ip`) e a porta acedida, e fecha a ligação sem enviar qualquer byte.

### 2. Detetor, Entropia e Mini-IDS (`backend/detector.py`, `backend/ids.py`)
- **Referência móvel congelada durante anomalias:** as janelas móveis só atualizam no estado `NORMAL`, para evitar que um ataque prolongado passe a contar como tráfego normal.
- **Entropia de Shannon de portas:** mede a dispersão das portas novas e sondadas na janela recente:
  $$H(X) = -\sum_{i} p_i \log_2(p_i)$$
  Tráfego normal concentrado em poucas portas mantém entropia baixa; varrimentos espalhados levam $H(X)$ acima de `3.6 bits` (`>= 14` eventos) e disparam `IDS-ENTROPY`.
- **Máquina de estados com histerese:** alterna entre `NORMAL`, `ANOMALY` (entrada em `severity >= 0.35`, saída em `<= 0.15` com decaimento `0.80`) e `THROTTLED` (em rajadas `FLOOD`, abranda o envio WebSocket para manter o browser fluido).
- **Regras Mini-IDS:** `IDS-CANARY`, `IDS-TX`, `IDS-RX`, `IDS-ENTROPY`, `IDS-SCAN`, `IDS-SPIKE` e `IDS-FLOOD`.

### 3. Motor de áudio (`frontend/js/audio_engine.js`)
- **Progressão lenta:** 4 acordes (`Am9, Fmaj9, Dm9, Em11`) com transição suave, oscilação de fita (*tape wobble* a `0.26 Hz`), eco filtrado e *limiter* (`DynamicsCompressorNode`).
- **Sons por regra IDS:** toque duplo agudo em `IDS-CANARY`, subida melódica em `IDS-TX`, grave descendente em `IDS-RX`/`IDS-FLOOD` e pulsos curtos em `IDS-SCAN`/`IDS-ENTROPY`.
- **FFT (`AnalyserNode`, 256 amostras):** extrai bandas normalizadas de graves, médios e agudos em cada fotograma para modular o shader visual.

### 4. Motor visual datamosh (`frontend/js/visual_engine.js`)
- **WebGL2 Ping-Pong FBO (2 passes):**
  1. *Passe de feedback (`MOSH_FRAGMENT_SHADER`):* mistura o par de imagens em *crossfade* com o fotograma anterior (`u_prevFrame`), deslocando blocos (`30x18`), faixas horizontais e canais RGB consoante `severity` e FFT.
  2. *Passe de ecrã (`DISPLAY_FRAGMENT_SHADER`):* aplica grão determinístico e corte de luminância em picos extremos fora do loop de feedback.
- **Padrões de base:** 4 composições geométricas monocromáticas geradas em Canvas 2D (`1280x720`) sem texto, que podem ser substituídas por uma pasta local de imagens do utilizador.
