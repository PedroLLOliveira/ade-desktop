# Referência de desempenho no Linux

## Candidato publicado v1.0.0-rc.1

O [relatório do DEB](evidencias/v1.0.0-rc.1/desempenho.json) identifica o commit publicado, os hashes da CLI e da janela, o hardware e as amostras. A máquina estava em uso durante a coleta. O primeiro ensaio coincidiu com uma inferência local, e a sessão prolongada coincidiu em parte com uma compilação. Os resultados servem de referência para esta máquina. Não atribuímos as diferenças a uma única mudança.

| Projeto | Abertura p95 de 30 | PSS em 60 s | Digitação p95 de 100 com quatro sessões |
| --- | ---: | ---: | ---: |
| Meta | ≤ 2.000 ms | ≤ 300 MiB | ≤ 50 ms |
| Órbita | 1948,21 ms | 166,05 MiB | 56 ms |
| Órbita + 6.000 arquivos | 2105,53 ms | 166,19 MiB | 67 ms |

A memória atingiu a meta nos dois projetos. A abertura ficou dentro da meta no projeto pequeno. A digitação ficou acima da meta em ambos. O próximo teste de latência deve separar a atualização do editor das renderizações das quatro sessões em execução.

A jornada durou 240,39 s e completou 205 ciclos. O roteiro alternou a edição e as sessões, buscou no histórico e exercitou o terminal e as ferramentas descritas no relatório. A revisão de 12.000 linhas com 1.000 trechos abriu em 738 ms. O histórico tinha 6.000 eventos.

| Fase | ADE e WebView (MiB) | Ferramentas (MiB) |
| --- | ---: | ---: |
| Antes | 174,56 | 0,0 |
| Revisão | 330,59 | 383,5 |
| Após fechar ferramentas | 329,08 | 0,0 |

Após fechar a janela, nenhum processo observado permaneceu ativo. O terminal no Docker usou 664 KiB durante a revisão. A ADE encerrou o contêiner, o terminal local, o servidor TypeScript e o GDB. A PSS da janela ficou 154,52 MiB acima do valor inicial enquanto a revisão continuou aberta. Valores desconhecidos aparecem como `null`. Windows e macOS ainda não têm série equivalente neste protocolo. Para repetir, extraia o DEB publicado e use os comandos da seção **Reproduzir** com os binários extraídos e `ADE_JOURNEY_SECONDS=240`.

## Pacotes publicados antes das otimizações de abertura e digitação

Medições dos DEBs extraídos no Ubuntu 24.04.5 x64, Core i5-12450H, 12 CPUs lógicas, 19,24 GiB de RAM, Node 22.13.1 e WebKitGTK 2.52.6 em Xvfb 1600 × 1000 × 24 sem DMABUF. A máquina estava em uso. Os arquivos registram o commit de cada build, o do roteiro e os SHA-256 da janela e da CLI. Os tempos incluem a criação da sessão do WebKitWebDriver e terminam quando o CodeMirror recebe foco. A digitação mede até o segundo quadro após cada tecla, com quatro processos emitindo eventos. Cada ensaio confere o texto digitado e a resposta parcial no painel.

| Pacote e projeto | Abertura p95 de 30 | PSS após 60 s | Digitação p95 de 100 |
| --- | ---: | ---: | ---: |
| Meta | ≤ 2.000 ms | ≤ 300 MiB | ≤ 50 ms |
| [v0.4.0 · Órbita](evidencias/v0.4.0/desempenho.json) | 2.774,62 ms | 203,18 MiB | 102 ms |
| [v0.6.0-rc.1 · Órbita](evidencias/v0.6.0-rc.1/desempenho.json) | 3.171,46 ms | 218,69 MiB | 67 ms |
| v0.6.0-rc.1 · Órbita + 6.000 arquivos | 2.969,92 ms | 218,87 MiB | 65 ms |

Na rc.1 a jornada de 240,61 s concluiu 170 ciclos e exibiu a revisão de 12.000 linhas com 1.000 trechos. A PSS da ADE chegou a 382,74 MiB na revisão, com mais 383,22 MiB de ferramentas. Ao fechar as ferramentas, o aplicativo manteve 379,13 MiB. Depois de fechar a janela não ficaram processos ou contêineres do teste. A meta de 300 MiB é medida em repouso antes da jornada. O aumento durante a revisão ainda merece acompanhamento.

A revisão seguinte carrega o editor na abertura, deixa a revisão para o primeiro uso e restaura as abas em paralelo com o histórico. A posição do cursor continua no estado persistido de cada projeto. Durante a edição ela fica separada das dimensões dos painéis e a digitação preserva o cache das abas. O texto em fluxo atualiza a conversa sem reconsultar o contexto completo da tarefa a cada trecho. As metas só podem ser avaliadas de novo com a série completa no pacote correspondente.

## Referência anterior de desenvolvimento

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
