# Arquitetura do Sistema — NetGlitch

O **NetGlitch** é um sistema **100% determinístico e algorítmico** de sonificação passiva de rede local e visualização reativa de anomalias em tempo real. Não utiliza modelos de Inteligência Artificial, não efetua inspeção profunda de conteúdo cifrado (DPI) e não altera regras de firewall (IPS).

---

## Diagrama de Arquitetura

```mermaid
flowchart LR
    subgraph Fontes["Camada de Recolha Passiva (Backend Python)"]
        PS["PsutilSource (RX/TX e --iface)"]
        UDP["UdpTelemetrySource (Abordagem B / ESP32)"]
        SC["ScapySource (Opcional L3/L4 com Fallback)"]
        CN["CanaryMonitor (Portas TCP 2222, 2323, 3389, 4444, 8081)"]
    end

    subgraph Analise["Análise Determinística"]
        DET["AnomalyDetector (Média Móvel, Z-Score, Histerese)"]
        IDS["Mini-IDS + Entropia de Shannon (backend/ids.py)"]
    end

    subgraph Transporte["Servidor Único (Porta 8000)"]
        HUB["TelemetryHub (HTTP Estático + WebSocket /ws + Throttling)"]
    end

    subgraph Browser["Motor Audiovisual & Consola (Frontend)"]
        AUD["AudioEngine (Web Audio API, Acordes, Timbres IDS, FFT)"]
        VIS["VisualEngine (WebGL2 Ping-Pong FBO Datamosh)"]
        HUD["Consola Técnica (Gráfico RX/TX, Histórico, CSV/JSON)"]
    end

    PS --> DET
    UDP --> DET
    SC --> DET
    CN --> DET
    DET <--> IDS
    DET --> HUB
    HUB -- "JSON Telemetria (150 ms / Throttled 300 ms)" --> AUD
    HUB --> VIS
    HUB --> HUD
    AUD -- "Bandas FFT (Graves, Médios, Agudos)" --> VIS
    AUD -- "FFT + Acorde Atual" --> HUD
```

---

## Componentes Principais

### 1. Recolha de Métricas e Deception (`backend/sensor.py`, `backend/sources.py`, `backend/canary.py`)
- **Interface comum `TelemetrySource`:** permite alternar entre captura local portátil (`psutil`), telemetria externa via datagramas JSON (`udp`, preparada para sensores externos como ESP32) e captura L3/L4 opcional (`scapy`, com *fallback* automático para `psutil` quando Npcap não está presente).
- **Separação Direcional (`RX` vs `TX`):** mede separadamente `rx_bytes_per_sec` e `tx_bytes_per_sec` na interface escolhida (`--iface`), distinguindo picos de entrada (*flood*/download) de picos de saída (*upload*/possível exfiltração).
- **Portas Canário Passivas (`CanaryMonitor`):** escuta portas TCP não privilegiadas de engodo, regista o IP remoto (`source_ip`) e a porta tocada, e encerra a ligação imediatamente sem enviar qualquer byte.

### 2. Detetor Determinístico, Entropia e Mini-IDS (`backend/detector.py`, `backend/ids.py`)
- **Baseline adaptativo congelado durante ataques:** as janelas móveis de tráfego só são alimentadas no estado `NORMAL`, impedindo que um ataque prolongado normalize a média de referência.
- **Entropia de Shannon de portas:** mede a dispersão de portas novas e sondadas na janela recente:
  $$H(X) = -\sum_{i} p_i \log_2(p_i)$$
  Tráfego normal concentrado em poucas portas mantém entropia baixa; varrimentos distribuídos elevam $H(X)$ acima de `3.6 bits` (`>= 14` eventos), ativando `IDS-ENTROPY`.
- **Máquina de estados com histerese:** transita entre `NORMAL`, `ANOMALY` (entrada em `severity >= 0.35`, saída em `<= 0.15` com decaimento exponencial `0.80`) e `THROTTLED` (em rajadas extremas `FLOOD`, reduzindo a cadência de emissão WebSocket para preservar os 60 FPS no browser).
- **Regras explicáveis Mini-IDS:** `IDS-CANARY`, `IDS-TX`, `IDS-RX`, `IDS-ENTROPY`, `IDS-SCAN`, `IDS-SPIKE` e `IDS-FLOOD`.

### 3. Motor de Áudio Procedural (`frontend/js/audio_engine.js`)
- **Progressão harmónica lenta:** 4 acordes (`Am9 → Fmaj9 → Dm9 → Em11`) com transição suave de frequências, oscilação lenta de fita (*tape wobble* a `0.26 Hz`), eco filtrado e *limiter* (`DynamicsCompressorNode`) de proteção auditiva.
- **Assinaturas sonoras por regra IDS:** toque cristalino duplo em `IDS-CANARY`, subida melódica em `IDS-TX`, gota grave descendente em `IDS-RX`/`IDS-FLOOD` e micro-pulsos IDM curtos em `IDS-SCAN`/`IDS-ENTROPY`.
- **Análise espectral FFT (`AnalyserNode`, 256 amostras):** extrai energias normalizadas de graves, médios e agudos em cada fotograma para modular os shaders visuais.

### 4. Motor Visual Datamosh (`frontend/js/visual_engine.js`)
- **Pipeline WebGL2 Ping-Pong FBO (2 passes):**
  1. *Passe de Feedback (`MOSH_FRAGMENT_SHADER`):* combina o par de imagens em *crossfade* com o fotograma anterior (`u_prevFrame`), deslocando macroblocos (`30×18`), faixas horizontais e canais RGB conforme `severity` + bandas FFT.
  2. *Passe de Ecrã (`DISPLAY_FRAGMENT_SHADER`):* aplica grão fino determinístico e corte seco de luminância (estilo perda de sincronismo de sinal) em picos extremos fora do loop de feedback.
- **Composições Geométricas de Base:** 4 padrões monocromáticos de alto contraste gerados em Canvas 2D (`1280×720`) sem texto nem elementos decorativos supérfluos, substituíveis a qualquer momento por uma pasta local de imagens do utilizador.
