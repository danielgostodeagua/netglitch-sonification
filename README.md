# NetGlitch

**Sonificação Passiva de Rede e Visualização Reativa de Anomalias em Tempo Real**

Protótipo determinístico de monitorização passiva de rede local (*Network Sonification*) que traduz metadados de tráfego e eventos de segurança (`RX`/`TX`, sondagens de portas, entropia de Shannon e portas canário) em síntese sonora ambiente (**Web Audio API + FFT**) e distorção visual *datamosh* com *Ping-Pong Framebuffers* (**WebGL2 / GLSL**).

## O que faz
- **Determinístico:** usa DSP, FFT, médias móveis, *Z-score*, Entropia de Shannon e shaders GLSL, sem modelos de IA nem redes neurais em execução.
- **Passivo:** sem inspeção de conteúdo cifrado (DPI) e sem bloqueio ativo na firewall (IPS).
- **Monitorização de rede:**
  - Separação entre **`RX` (entrada)** e **`TX` (saída)** com escolha de interface (`--iface`).
  - **Portas canário TCP passivas** (`2222, 2323, 3389, 4444, 8081`) sem privilégios de administrador e com registo do **IP de origem**.
  - **Regras Mini-IDS** (`IDS-CANARY`, `IDS-TX`, `IDS-RX`, `IDS-ENTROPY`, `IDS-SCAN`, `IDS-SPIKE`, `IDS-FLOOD`) e cálculo de **Entropia de Shannon** em bits.
  - **Fontes de dados:** `psutil` (Abordagem A portátil), `udp` (Abordagem B externa para ESP32 ou emissor local) e `scapy` opcional com *fallback* automático.
- **Áudio, vídeo e registos:**
  - Síntese ambiente com 4 acordes lentos (`Am9, Fmaj9, Dm9, Em11`), *tape wobble*, eco filtrado e sons diferentes por regra IDS.
  - 4 composições geométricas monocromáticas de base e suporte para carregar uma pasta local de imagens (ou arrastar e largar).
  - Exportação local de evidências em **CSV** e **JSON**.

## Arquitetura Resumida

```mermaid
flowchart LR
    S["Fontes (psutil / UDP / scapy) + Portas canário"] --> D["Detetor + Mini-IDS + Entropia"]
    D --> W["Servidor HTTP + WebSocket (/ws)"]
    W --> A["Web Audio API (Acordes + Timbres IDS + FFT)"]
    W --> V["WebGL2 Shaders (Ping-Pong FBO datamosh)"]
    A -- "FFT (G/M/A)" --> V
    W --> H["Painel técnico (Gráfico RX/TX + CSV/JSON)"]
```

- Arquitetura detalhada: [docs/arquitetura.md](docs/arquitetura.md)
- Comparação empírica (`psutil` vs `UDP`): [docs/comparacao-abordagens.md](docs/comparacao-abordagens.md)

## Instalação e Execução

Requer [uv](https://docs.astral.sh/uv/) e um browser com suporte a WebGL2.

```powershell
# 1. Instalar dependências no ambiente virtual
uv sync

# 2. Arrancar o servidor e abrir em modo janela de app
uv run python -m backend.server --open
```

No Windows, também podes fazer duplo clique em **`iniciar.bat`** para arrancar o NetGlitch em segundo plano na barra de tarefas (sem terminal aberto).

Ou abrir manualmente **`http://127.0.0.1:8000`**.

### Opções úteis do servidor
```powershell
# Executar em segundo plano na barra de tarefas com luz de estado e notificações
uv run python -m backend.server --tray

# Executar em modo barra de tarefas sem janela de terminal no Windows
.\.venv\Scripts\pythonw.exe -m backend.server --tray

# Listar placas de rede disponíveis
uv run python -m backend.server --list-ifaces

# Isolar apenas a interface Wi-Fi
uv run python -m backend.server --iface WiFi --open

# Executar em modo Abordagem B (receber telemetria externa via UDP na porta 9000)
uv run python -m backend.server --source udp --udp-port 9000
```

### Atalhos na Interface
- **`H`**: ocultar ou mostrar o painel técnico
- **`M`**: iniciar ou silenciar áudio
- **`N`**: passar à imagem ou composição seguinte
- **`F`**: alternar ecrã inteiro

## Simulação de Anomalias e Teste com Telemóvel

Com o servidor ativo num terminal, abre um **segundo terminal** para disparar cenários controlados:

```powershell
# Tocar nas portas canário locais para disparar IDS-CANARY com IP de origem
uv run python scripts/simulate_traffic.py canary

# Simular varrimento rápido de 24 portas para disparar IDS-SCAN / IDS-ENTROPY
uv run python scripts/simulate_traffic.py scan

# Simular rajada de tráfego local (~1.4 MB/s multicast TTL=1) para disparar IDS-TX / spike
uv run python scripts/simulate_traffic.py spike

# Enviar sequência Normal, Scan, Spike e Recuperação para --source udp
uv run python scripts/simulate_traffic.py udp
```

### Teste real a partir do telemóvel (mesmo Wi-Fi ou hotspot)
1. Descobre o endereço IPv4 do portátil (`ipconfig`).
2. Inicia o servidor a escutar na rede local:
   ```powershell
   uv run python -m backend.server --host 0.0.0.0 --iface WiFi --open
   ```
3. No telemóvel (ligado ao mesmo Wi-Fi ou hotspot), abre `http://<IP_DO_PORTATIL>:2222` no browser ou corre uma sondagem de portas. O painel regista logo **`IDS-CANARY`** ou **`IDS-SCAN`** com o IP real do telemóvel.

## Benchmark e Testes Automatizados

```powershell
# Correr a suite completa de testes (18 testes)
uv run pytest -v

# Repetir o benchmark comparativo Abordagem A (psutil) vs Abordagem B (UDP)
uv run python scripts/benchmark.py --samples 40 --interval-ms 100
```

Resumo dos resultados medidos em Windows (`N = 40`, `100 ms`):
- **`psutil` (Abordagem A):** latência mediana **`18.05 ms`** (`p95 = 24.05 ms < 50 ms`), CPU média **`6.94%`**.
- **`udp` (Abordagem B, host local):** latência mediana **`33.06 ms`**, tempo de avaliação cerca de 62 vezes menor (`0.296 ms`), CPU média **`2.59%`**.

## Estrutura do Projeto
```text
├── backend/
│   ├── canary.py          # Listeners TCP canário passivos
│   ├── detector.py        # Classificador determinístico com Z-score e histerese
│   ├── ids.py             # Regras Mini-IDS e Entropia de Shannon
│   ├── sensor.py          # Leitura RX/TX, sockets e escolha de interface via psutil
│   ├── server.py          # Servidor único HTTP estático e WebSocket (/ws)
│   ├── sources.py         # Fontes psutil, UDP e scapy opcional
│   └── tray.py            # Ícone na barra de tarefas com luz de estado e alertas
├── frontend/
│   ├── index.html         # Interface web e grelha de telemetria
│   ├── style.css          # Estilos e layout da interface
│   └── js/
│       ├── audio_engine.js      # Síntese ambiente Web Audio API, acordes e FFT
│       ├── evidence_exporter.js # Exportação local de evidências CSV e JSON
│       ├── main.js              # Cliente WS, gráfico RX/TX ao vivo e controlos
│       └── visual_engine.js     # WebGL2 Ping-Pong FBO datamosh e padrões base
├── scripts/
│   ├── benchmark.py       # Benchmark psutil vs UDP (gera CSV/JSON)
│   └── simulate_traffic.py# Gerador controlado de scan, spike, canary e UDP
├── tests/                 # Testes pytest (detetor, canários, Mini-IDS, fontes, tray)
├── docs/                  # Diagrama de arquitetura e comparação de abordagens
├── evidence/              # Resultados do benchmark e testes de validação
└── relatorio/             # Nota técnica em LaTeX, bibliografia e figuras
```
