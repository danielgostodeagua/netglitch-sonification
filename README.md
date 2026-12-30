# NetGlitch

**Sonificação Passiva de Rede e Visualização Reativa de Anomalias em Tempo Real**

Protótipo determinístico de monitorização passiva de rede local (*Network Sonification*) que traduz metadados de tráfego e eventos de segurança (`RX`/`TX`, sondagens de portas, entropia de Shannon e portas canário) em síntese sonora ambiente procedural (**Web Audio API + FFT**) e distorção visual **Datamosh** com *Ping-Pong Framebuffers* (**WebGL2 / GLSL**).

---

## Destaques Técnicos
- **100% Determinístico e Algorítmico:** DSP, FFT, médias móveis, *Z-score*, Entropia de Shannon e shaders GLSL — zero modelos de IA/redes neurais em execução.
- **Estritamente Passivo:** sem inspeção de conteúdo cifrado (DPI) e sem bloqueio ativo na firewall (IPS).
- **Cibersegurança e Visibilidade L3/L4:**
  - Separação direcional **`RX` (entrada)** vs **`TX` (saída)** e escolha de interface (`--iface`).
  - **Portas Canário TCP passivas** (`2222, 2323, 3389, 4444, 8081`) sem privilégios de administrador, com identificação do **IP de origem**.
  - **Regras Mini-IDS explicáveis** (`IDS-CANARY`, `IDS-TX`, `IDS-RX`, `IDS-ENTROPY`, `IDS-SCAN`, `IDS-SPIKE`, `IDS-FLOOD`) e cálculo de **Entropia de Shannon** em bits.
  - **Fontes intercambiáveis:** `psutil` (Abordagem A portátil), `udp` (Abordagem B externa estilo ESP32) e `scapy` opcional com *fallback* automático.
- **Experiência Audiovisual:**
  - Síntese ambiente com progressão harmónica lenta (`Am9 → Fmaj9 → Dm9 → Em11`), *tape wobble*, eco filtrado e timbres distintos por regra IDS.
  - 4 composições geométricas monocromáticas incluídas de base + carregamento de pasta local de imagens (ou *drag & drop*).
  - Exportação direta de evidências em **CSV** e **JSON** (estilo Mini-SIEM).

---

## Arquitetura Resumida

```mermaid
flowchart LR
    S["Fontes (psutil / UDP / scapy) + Portas Canário"] --> D["Detetor + Mini-IDS + Entropia"]
    D --> W["Servidor HTTP + WebSocket (/ws)"]
    W --> A["Web Audio API (Acordes + Timbres IDS + FFT)"]
    W --> V["WebGL2 Shaders (Ping-Pong FBO Datamosh)"]
    A -- "FFT (G/M/A)" --> V
    W --> H["Consola Técnica (Gráfico RX/TX + CSV/JSON)"]
```

- Documentação detalhada da arquitetura: [docs/arquitetura.md](docs/arquitetura.md)
- Estudo comparativo empírico (`psutil` vs `UDP`): [docs/comparacao-abordagens.md](docs/comparacao-abordagens.md)

---

## Instalação e Execução Rápida

Requer [uv](https://docs.astral.sh/uv/) e um browser com suporte a WebGL2.

```powershell
# 1. Instalar dependências no ambiente virtual
uv sync

# 2. Arrancar o servidor e abrir automaticamente em modo janela de app
uv run python -m backend.server --open
```

No Windows, também podes simplesmente fazer duplo clique em **`iniciar.bat`** para arrancar o *NetGlitch* em segundo plano na barra de tarefas (sem abrir terminal).

Também podes abrir manualmente **`http://127.0.0.1:8000`**.

### Opções úteis do servidor
```powershell
# Executar em segundo plano na barra de tarefas (system tray) com luz de estado e notificações
uv run python -m backend.server --tray

# Executar em modo bandeja totalmente sem janela de terminal no Windows
.\.venv\Scripts\pythonw.exe -m backend.server --tray

# Listar placas de rede disponíveis no sistema
uv run python -m backend.server --list-ifaces

# Isolar apenas a interface Wi-Fi
uv run python -m backend.server --iface WiFi --open

# Executar em modo Abordagem B (receber telemetria externa via UDP na porta 9000)
uv run python -m backend.server --source udp --udp-port 9000
```

### Atalhos na Interface
- **`H`** — Ocultar / mostrar painel técnico (modo instalação limpa)
- **`M`** — Iniciar / silenciar áudio
- **`N`** — Avançar para a próxima imagem ou arte procedural
- **`F`** — Alternar ecrã inteiro

---

## Simulação de Anomalias e Teste com Smartphone

Com o servidor ativo num terminal, abre um **segundo terminal** para disparar cenários controlados:

```powershell
# Tocar nas portas canário locais -> dispara IDS-CANARY com IP de origem
uv run python scripts/simulate_traffic.py canary

# Simular varrimento rápido de 24 portas -> dispara IDS-SCAN / IDS-ENTROPY
uv run python scripts/simulate_traffic.py scan

# Simular rajada de tráfego local (~1.4 MB/s multicast TTL=1) -> dispara IDS-TX / spike
uv run python scripts/simulate_traffic.py spike

# Enviar sequência completa Normal -> Scan -> Spike -> Recuperação para --source udp
uv run python scripts/simulate_traffic.py udp
```

### Teste real a partir do telemóvel (mesma rede Wi-Fi ou hotspot)
1. Descobre o endereço IPv4 do portátil (`ipconfig`).
2. Inicia o servidor escutando na rede local:
   ```powershell
   uv run python -m backend.server --host 0.0.0.0 --iface WiFi --open
   ```
3. No telemóvel (ligado ao mesmo Wi-Fi/hotspot), acede a `http://<IP_DO_PORTATIL>:2222` no browser ou corre uma sondagem de portas — o painel regista imediatamente **`IDS-CANARY`** / **`IDS-SCAN`** com o IP real do telemóvel.

---

## Benchmark e Testes Automatizados

```powershell
# Executar a suite completa de testes unitários e de integração (14 testes)
uv run pytest -v

# Reproduzir o benchmark comparativo Abordagem A (psutil) vs Abordagem B (UDP)
uv run python scripts/benchmark.py --samples 40 --interval-ms 100
```

Resumo dos resultados medidos em Windows (`N = 40`, `100 ms`):
- **`psutil` (Abordagem A):** latência mediana **`18.05 ms`** (`p95 = 24.05 ms < 50 ms`), CPU média **`6.94%`**.
- **`udp` (Abordagem B — host):** latência mediana **`33.06 ms`**, custo de avaliação ~62× menor (`0.296 ms`), CPU média **`2.59%`**.

---

## Estrutura do Projeto
```text
├── backend/
│   ├── canary.py          # Listeners TCP canário estritamente passivos
│   ├── detector.py        # Classificador determinístico com Z-score e histerese
│   ├── ids.py             # Regras Mini-IDS explicáveis e Entropia de Shannon
│   ├── sensor.py          # Leitura RX/TX, sockets e seleção de interface via psutil
│   ├── server.py          # Servidor único HTTP estático + WebSocket (/ws)
│   ├── sources.py         # Fontes intercambiáveis: psutil, UDP e scapy opcional
│   └── tray.py            # Ícone leve na barra de tarefas com luz de estado e alertas
├── frontend/
│   ├── index.html         # Interface web e grelha de telemetria
│   ├── style.css          # Estilos e layout da interface
│   └── js/
│       ├── audio_engine.js      # Síntese ambiente Web Audio API + acordes + FFT
│       ├── evidence_exporter.js # Exportação local de evidências CSV e JSON
│       ├── main.js              # Cliente WS, gráfico RX/TX ao vivo e controlos
│       └── visual_engine.js     # WebGL2 Ping-Pong FBO Datamosh + padrões base
├── scripts/
│   ├── benchmark.py       # Benchmark empírico psutil vs UDP (gera CSV/JSON)
│   └── simulate_traffic.py# Gerador controlado de scan, spike, canary e UDP
├── tests/                 # Testes pytest (detetor, canários, Mini-IDS, fontes)
├── docs/                  # Diagrama de arquitetura e relatório comparativo
└── evidence/              # Resultados medidos do benchmark
```
