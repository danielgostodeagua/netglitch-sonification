# Comparação entre Abordagem A (`psutil`) e Abordagem B (`UDP`)

Este documento regista o teste comparativo da decisão técnica definida na proposta (Questões 4 e 5): comparar a captura local no portátil (**Abordagem A**) com a receção externa via UDP (**Abordagem B**, pensada para um microcontrolador como o ESP32).

## Metodologia e Ambiente
- **Data da medição:** `2026-12-30T20:20:12Z` (Windows, Python `3.14.3`)
- **Comando reprodutível:**
  ```powershell
  uv run python scripts/benchmark.py --samples 40 --interval-ms 100
  ```
- **Dados em bruto:** [benchmark_results.json](../evidence/benchmark_results.json) e [benchmark_results.csv](../evidence/benchmark_results.csv)
- **Amostragem:** `N = 40` amostras úteis por modo (após 2 amostras de aquecimento), intervalo de `100 ms` (`10 Hz`), incluindo cliente WebSocket real em `127.0.0.1`.
- **Nota:** nesta medição, o modo `udp` usou um emissor JSON local em `127.0.0.1` a simular telemetria externa (alternando tráfego normal e rajadas). Com um ESP32 físico por Wi-Fi, ainda se somariam o atraso do rádio/rede e o custo de captura no microcontrolador.

## Resultados Medidos

| Critério | Abordagem A (`psutil`) | Abordagem B (`udp`, host local) |
| --- | ---: | ---: |
| Amostras (`N`) | 40 | 40 |
| Intervalo (`ms`) | 100 | 100 |
| Latência média (captura até ao cliente WS) | **19.35 ms** | 42.38 ms |
| Latência mediana | **18.05 ms** | 33.06 ms |
| Latência p95 | **24.05 ms** | 83.00 ms |
| Latência máxima | **54.28 ms** | 87.63 ms |
| Tempo médio `sample() + evaluate()` | 18.372 ms | **0.296 ms** |
| Tempo p95 `sample() + evaluate()` | 23.212 ms | **0.432 ms** |
| CPU média do processo anfitrião | 6.94% | **2.59%** |
| CPU máxima do processo anfitrião | 26.0% | **15.4%** |

## Análise dos resultados

1. **Latência ponta-a-ponta (meta `< 50 ms`):**
   - A **Abordagem A (`psutil`)** manteve latência baixa e estável (mediana `18.05 ms`, p95 `24.05 ms`), porque captura e envio WebSocket acontecem no mesmo ciclo.
   - A **Abordagem B (`udp`)** teve maior variação (média `42.38 ms`, p95 `83.00 ms`), por causa do desfasamento entre o relógio do emissor externo e o ciclo de *polling* de `100 ms` do servidor (um pacote pode esperar quase um ciclo inteiro antes de seguir pelo WebSocket).

2. **Consumo de CPU no portátil:**
   - A **Abordagem B (`udp`)** baixou bastante o trabalho no portátil: `sample() + evaluate()` demorou **`0.296 ms`** contra **`18.372 ms`** no `psutil` (cerca de 62 vezes mais leve por ciclo), descendo a CPU média do processo de `6.94%` para `2.59%`.
   - Mesmo assim, os `6.94%` do `psutil` a `10 Hz` deixam bastante margem para o WebGL2 e a Web Audio API no browser.

3. **Portabilidade e restrições de rede/SO:**
   - **`psutil` (Abordagem A):** não precisa de hardware extra, drivers (Npcap) nem privilégios de administrador; funciona logo em redes escolares ou hotspots isolados. Limite: não lê flags TCP L4 nem pacotes de portas fechadas sem ajuda das portas canário.
   - **`scapy` (Abordagem A profunda, opcional):** permite ler cabeçalhos L3/L4 (`SYN`, portas de destino), mas depende de Npcap e permissões. No NetGlitch faz *fallback* automático para `psutil`.
   - **`udp` / ESP32 (Abordagem B):** faz sentido em instalações dedicadas ou quando se quer poupar CPU no portátil, mas depende de hardware adicional e permissão para escutar UDP na rede local.

## Conclusão
Para o protótipo principal e demonstrações portáteis, a **Abordagem A (`psutil` e portas canário passivas)** é a escolha mais fiável: cumpre a meta de latência (`p95 = 24.05 ms < 50 ms`), dispensa hardware externo e ajuda a apanhar scans através das portas canário. A **Abordagem B (`udp`)** continua integrada na mesma interface (`backend/sources.py`) como opção mais leve em CPU (e a variação poderia descer se o servidor enviasse logo ao receber cada datagrama UDP em vez de esperar pelo próximo *tick* de *polling*).
