# NetGlitch

**Sonificação Passiva de Rede e Visualização Reativa de Anomalias em Tempo Real**

Protótipo determinístico de monitorização passiva de rede local (*Network Sonification*) que traduz atividade de rede em tempo real (taxa de bytes, pacotes, ligações ativas e deteção de anomalias/*port scans*) em síntese sonora procedural (Web Audio API + FFT) e distorções visuais reativas (WebGL2 / GLSL).

## Regra Técnica Base
- **100% determinístico e algorítmico** (sem modelos de IA nem redes neurais em execução).
- Sem inspeção de conteúdo cifrado (DPI) nem bloqueio ativo na firewall (IPS).

## Stack
- **Backend / Sensor:** Python (`uv`), `psutil`, `websockets`
- **Frontend / AV:** HTML/CSS/JS nativo, Web Audio API (`AnalyserNode` FFT), WebGL2 / GLSL

## Como Executar
```powershell
uv sync
uv run python -m backend.server
```
Depois abre **`http://127.0.0.1:8000`** no browser, clica em **Iniciar Áudio** e carrega uma pasta local de imagens (ou arrasta imagens para a janela).

## Testes
```powershell
uv run pytest -v
```
