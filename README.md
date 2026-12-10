# NetGlitch

**Sonificação Passiva de Rede e Visualização Reativa de Anomalias em Tempo Real**

Protótipo determinístico de monitorização passiva de rede local (*Network Sonification*) que traduz atividade de rede em tempo real (taxa de bytes, pacotes, ligações ativas e deteção de anomalias/*port scans*) em síntese sonora procedural (Web Audio API + FFT) e distorções visuais estilo *Glitch-Synth* e *Datamosh* (WebGL2 / GLSL).

## Regra Técnica Base
- **100% determinístico e algorítmico** (sem modelos de IA nem redes neurais em execução).
- Sem inspeção de conteúdo cifrado (DPI) nem bloqueio ativo na firewall (IPS).

## Stack Inicial
- **Backend / Sensor:** Python (`uv`), `psutil`, `websockets`
- **Frontend / AV:** HTML/JS nativo, Web Audio API (`AnalyserNode` FFT), WebGL2 / GLSL

## Configuração Inicial
```powershell
uv sync
```
