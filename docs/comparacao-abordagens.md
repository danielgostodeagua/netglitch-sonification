# Relatório Comparativo — Abordagem A (`psutil`) vs Abordagem B (`UDP`)

Este documento regista o estudo empírico da decisão arquitetural definida na proposta (Questões 4 e 5): comparar a captura local no portátil (**Abordagem A**) com a ingestão externa via UDP (**Abordagem B**, desenhada para um microcontrolador como ESP32).

## Metodologia e Ambiente
- **Data da medição:** `2026-12-30T20:20:12Z` (Windows, Python `3.14.3`)
- **Comando reprodutível:**
  ```powershell
  uv run python scripts/benchmark.py --samples 40 --interval-ms 100
  ```
- **Dados em bruto:** [benchmark_results.json](../evidence/benchmark_results.json) e [benchmark_results.csv](../evidence/benchmark_results.csv)
- **Amostragem:** `N = 40` amostras úteis por modo (após 2 amostras de aquecimento), intervalo de `100 ms` (`10 Hz`), incluindo cliente WebSocket real em `127.0.0.1`.
- **Nota de transparência (Abordagem B):** nesta medição o modo `udp` usou um emissor JSON de referência em `127.0.0.1` a simular telemetria externa (alternando tráfego normal e rajadas). Em caso de uso de um ESP32 físico por Wi-Fi, somar-se-ia o tempo de rádio/rede e o custo de captura no microcontrolador.

---

## Resultados Medidos

| Critério | Abordagem A (`psutil`) | Abordagem B (`udp` — host) |
| --- | ---: | ---: |
| Amostras (`N`) | 40 | 40 |
| Intervalo (`ms`) | 100 | 100 |
| Latência média (captura → cliente WS) | **19.35 ms** | 42.38 ms |
| Latência mediana | **18.05 ms** | 33.06 ms |
| Latência p95 | **24.05 ms** | 83.00 ms |
| Latência máxima | **54.28 ms** | 87.63 ms |
| Tempo médio `sample() + evaluate()` | 18.372 ms | **0.296 ms** |
| Tempo p95 `sample() + evaluate()` | 23.212 ms | **0.432 ms** |
| CPU média do processo anfitrião | 6.94% | **2.59%** |
| CPU máxima do processo anfitrião | 26.0% | **15.4%** |

---

## Análise do Compromisso (*Trade-off*)

1. **Latência ponta-a-ponta (meta `< 50 ms`):**
   - A **Abordagem A (`psutil`)** manteve latência muito baixa e previsível (mediana `18.05 ms`, p95 `24.05 ms`), porque o instante de captura e o envio WebSocket acontecem no mesmo ciclo síncrono.
   - A **Abordagem B (`udp`)** apresentou maior variação (média `42.38 ms`, p95 `83.00 ms`), explicada pelo desalinhamento entre o relógio do emissor externo e o ciclo de *polling* de `100 ms` do servidor (um pacote pode esperar quase um ciclo inteiro antes de ser enviado pelo WebSocket).

2. **Consumo de CPU na máquina anfitriã:**
   - A **Abordagem B (`udp`)** reduziu drasticamente o trabalho no portátil: `sample() + evaluate()` levou **`0.296 ms`** contra **`18.372 ms`** no `psutil` (cerca de 62× mais leve por ciclo), baixando o CPU médio do processo de `6.94%` para `2.59%`.
   - Mesmo assim, os `6.94%` do `psutil` a `10 Hz` deixam margem confortável para o render WebGL2 e síntese Web Audio no browser.

3. **Portabilidade e resistência a restrições de rede/SO:**
   - **`psutil` (Abordagem A):** não requer hardware adicional, drivers (Npcap) nem privilégios de administrador; funciona de imediato em redes escolares ou hotspots isolados. Limitação: não lê flags TCP L4 nem pacotes de portas fechadas sem ajuda das portas canário.
   - **`scapy` (Abordagem A profunda, opcional):** oferece inspeção de cabeçalhos L3/L4 (`SYN`, portas de destino), mas depende de Npcap/permissões. No *NetGlitch* faz *fallback* automático para `psutil`.
   - **`udp` / ESP32 (Abordagem B):** ideal para instalações dedicadas ou alívio de CPU no portátil e captura RF externa, mas depende de hardware adicional e permissão de escuta UDP na rede local.

---

## Conclusão e Decisão Arquitetural
Para o protótipo principal e demonstrações portáteis, a **Abordagem A (`psutil` + portas canário passivas)** é a escolha padrão mais fiável: cumpre consistentemente a meta de latência (`p95 = 24.05 ms < 50 ms`), dispensa hardware externo e evita falsos negativos em scans através das portas canário. A **Abordagem B (`udp`)** permanece integrada através da mesma interface (`backend/sources.py`) como alternativa de menor consumo de CPU no anfitrião (e menor variação seria possível se o servidor emitisse imediatamente ao receber cada datagrama UDP em vez de esperar pelo próximo *tick* de *polling*).
