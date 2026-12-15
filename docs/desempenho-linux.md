# Referência de desempenho no Linux

A referência usa os binários da ADE compilados a partir de `d66d0f23e8b96aac811b57f9538594f7138a9fda` em perfil `release`, com Rust 1.96.1 e Node 22.13.1. A máquina foi um Acer Aspire A515-57 com Intel Core i5-12450H, 12 CPUs lógicas e 19,24 GiB de RAM, rodando Ubuntu 24.04.5 LTS x86-64 e kernel 7.0.0-44-generic. A janela Tauri usou WebKitGTK em Xvfb a 1600 × 1000 com 24 bits. As amostras foram coletadas no checkout indicado com os roteiros desta PR em desenvolvimento. Houve outras validações locais durante parte da coleta. Os checksums identificam o par de binários.

| Métrica | Meta | Órbita | Órbita + 6.000 arquivos |
| --- | ---: | ---: | ---: |
| Abertura até o editor receber foco, p95 de 30 aberturas | ≤ 2.000 ms | 2.839,01 ms | 2.918,18 ms |
| PSS da ADE e da WebView após 60 s | ≤ 300 MiB | 214,48 MiB | 214,46 MiB |
| Tecla até duas renderizações, p95 de 100 teclas com quatro sessões emitindo eventos | ≤ 50 ms | 115 ms | 79 ms |

A memória após 60 s ficou dentro da meta nos dois projetos. A abertura e a digitação ficaram acima da meta. Sistema operacional, compositor, aceleração gráfica e carga da máquina podem alterar os resultados. Windows e macOS ficaram sem medição. [Amostras do Órbita](evidencias/desempenho-linux/performance.json) · [Amostras do projeto grande](evidencias/desempenho-linux/performance-large.json)

## Sessão prolongada

A jornada durou 60,81 s e alternou 34 vezes entre edição, sessões e busca no histórico, com terminal local, terminal em Docker, TypeScript LSP e GDB DAP ativos. A revisão de 1.000 trechos em 12.000 linhas abriu em 326 ms e manteve 37 linhas do diff na árvore visual. O histórico continha 6.000 eventos sintéticos.

| Fase | PSS da ADE e da WebView | PSS das ferramentas locais | Memória do contêiner |
| --- | ---: | ---: | ---: |
| Antes da jornada | 226,62 MiB | 0 MiB | — |
| Maior amostra durante a jornada | 359,37 MiB | 404,60 MiB | 632 KiB |
| Revisão do diff | 397,54 MiB | 344,86 MiB | 628 KiB |
| Após fechar terminal, LSP e depurador | 397,21 MiB | 0 MiB | — |

Os máximos durante a jornada foram amostrados em instantes distintos. O PSS da ADE permaneceu em 397,21 MiB enquanto a janela ficou aberta, logo após fechar as ferramentas. O contêiner foi removido e nenhum PID observado permaneceu ativo após fechar a janela. [Amostras da jornada](evidencias/desempenho-linux/stress.json)

## Reproduzir

Use Python 3.11 ou superior, Node, WebKitWebDriver e Xvfb. Para exercitar o LSP, aponte `LSP_BIN` para o `typescript-language-server` preparado localmente, ou instale o servidor em `.local/tools/node_modules/.bin/`. O roteiro usa GCC e GDB com DAP para a depuração. Se houver Docker e uma imagem local, indique a imagem em `ADE_BENCH_IMAGE`. A imagem padrão é `node:22-bookworm-slim`. O roteiro usa apenas imagens já disponíveis.

```sh
npm ci
npm run build
cargo build --locked --release --workspace --features ade-desktop/custom-protocol
export ADE_APP="$PWD/target/release/ade-desktop" ADE_BIN="$PWD/target/release/ade"
export ADE_BUILD_COMMIT="$(git rev-parse HEAD)" ADE_BUILD_PROFILE=release
export ADE_BENCH_DISPLAY='Xvfb 1600x1000x24'

xvfb-run -a -s '-screen 0 1600x1000x24' python3 tests/performance.py
ADE_STRESS=1 xvfb-run -a -s '-screen 0 1600x1000x24' python3 tests/performance.py
xvfb-run -a -s '-screen 0 1600x1000x24' python3 tests/stress.py
```

Para medir a versão de referência, compile os dois binários no commit indicado e ajuste `ADE_APP`, `ADE_BIN` e `ADE_BUILD_COMMIT` no checkout que contém os roteiros. Cada ensaio gera um JSON em `.local/` ou em `ADE_BENCH_OUTPUT`. Valores `null` representam medições desconhecidas. Uma lista vazia indica que a ADE não reportava contêineres gerenciados no instante da captura. Uma execução sem Docker ou sem a imagem local registra o uso de contêiner como desconhecido.
