# Relatório de validação da ADE

## Publicar uma versão pelo GitHub

Os PRs para a `main` compilam e executam os checks de Linux, Windows e macOS. Se a versão dos manifestos tiver um sufixo de pré-release, o CI da PR também disponibiliza os três instaladores nos artefatos. Para gerá-los sob demanda, execute **Actions → Build ADE Desktop → Run workflow** com a opção de instaladores ativada.

1. Prepare e revise a versão na `main` antes de publicar. Use o agente **ADE · Preparar versão** com `preparar X.Y.Z` para uma release estável ou `preparar X.Y.Z-rc.1` para uma pré-release.
2. Em **Actions → Publicar ADE Desktop → Run workflow**, selecione `main` e informe exatamente a versão dos manifestos, sem o prefixo `v`. Escolha `release` para uma versão estável ou `prerelease` para versões com sufixo `-alpha.N`, `-beta.N` ou `-rc.N`. Use `macos_runner` para selecionar a imagem ARM64 das duas montagens. O padrão é `macos-15`. A opção `macos-26` permite iniciar uma execução com a outra imagem quando a fila estiver indisponível.
3. O workflow testa e gera DEB, NSIS e DMG nos sistemas correspondentes. Quando a primeira montagem termina com sucesso, a segunda começa em runners limpos. Em seguida, o workflow publica uma tag apontando para o commit da execução, os instaladores sem assinatura nativa, o pacote de exemplos do SDK e `SHA256SUMS`. A publicação sempre compara os ativos baixados do rascunho com a montagem original. A opção `provenance` fica desativada por padrão. Quando ativada, exige a atestação do GitHub antes de publicar. Confira o [alcance e o roteiro de verificação](assinatura-distribuicao.md). A pré-release inclui o link para o roteiro de homologação e preserva a release estável em destaque. A mesma tag não é publicada duas vezes.

Se a publicação for interrompida após a criação da tag, a execução pode ser repetida a partir do mesmo commit, desde que a tag ainda aponte para ele e não exista release ou rascunho com esse nome. Se já houver rascunho, confira o commit e os arquivos no GitHub antes de concluir a publicação.

### Preparar uma pré-release com os instaladores do PR

Quando faltarem runners na publicação, aproveite os instaladores já validados pela CI do PR mesclado. Com a tag existente no clone e o `gh` autenticado, informe o número do PR e o ID do workflow **Build ADE Desktop** que passou.

```sh
git fetch origin --tags
python3 scripts/promote-prerelease.py --tag "$TAG" --pull-request "$PR" --build-run "$RUN" --output ./release
```

O comando exige a mesma árvore de arquivos no checkout da CI e no commit da tag. Ele confere os três relatórios nativos, os hashes dos artefatos do Actions e dos instaladores e gera o SDK e o ZIP de fontes a partir da tag. O manifesto registra a execução e o commit da CI em `promoted` e identifica que houve uma montagem por plataforma. Envie os arquivos como rascunho de pré-release, baixe-os em uma pasta vazia e execute a conferência abaixo antes de publicar. Para uma release estável, use o workflow com duas montagens.

```sh
python3 scripts/assemble-release.py verify --tag "$TAG" --commit "$(git rev-parse "$TAG")" --output ./downloaded
```

A [matriz de confiança](confianca.md) descreve a revogação na janela e na CLI.

## Matriz de aceitação da v1.0.0-rc.1

A [pré-release](https://github.com/PedroLLOliveira/ade-desktop/releases/tag/v1.0.0-rc.1) corresponde ao commit `e7ed290cfc4413cb302e5b0f049d0693dc6f1ddc`. O [workflow de publicação](https://github.com/PedroLLOliveira/ade-desktop/actions/runs/51318391773) gerou os pacotes duas vezes. O [manifesto](https://github.com/PedroLLOliveira/ade-desktop/releases/download/v1.0.0-rc.1/distribution.json) registra diferenças binárias nos três instaladores entre as montagens. As fontes e o SDK coincidiram. Os sete ativos públicos passaram na conferência de tamanho e SHA-256. Os instaladores continuam sem assinatura de distribuição e o DMG sem notarização. A promoção para estável fica pendente.

| [Etapa](plano-tecnico.md) | Evidência e limites |
| --- | --- |
| Arquitetura Linux | A [matriz de oito combinações](evidencias/matriz.json) é histórica. A RC1 tem o roteiro do Órbita em perfil limpo, [provas autenticadas](evidencias/v1.0.0-rc.1/clis.json) e [medições](desempenho-linux.md) em projeto pequeno e grande. |
| Trabalho diário | O piloto descrito abaixo é anterior à RC1. Na RC1, a própria CLI produziu mudanças isoladas nos guias e nos testes. A [prova de recuperação](fluxo-recuperavel.md) registra as etapas com Claude, Codex e Qwen local e o estado da aplicação da proposta. |
| Engenharia de IA | O CI do pacote executou a comparação de agente e fluxo e a suíte de avaliação no Linux. A inspeção interativa da regressão no laboratório está documentada na matriz histórica. |
| Expansão | O [ensaio dos pacotes públicos](https://github.com/PedroLLOliveira/ade-desktop/actions/runs/51330297302) passou na instalação e recuperação em Linux e macOS e na integração com WSL 1. A sessão gráfica do Windows não confirmou a saída do terminal. As provas de janela e de permissões por plataforma continuam em [homologação](homologacao-nativa.md). |

A consulta de atualização a partir de um binário de desenvolvimento da série 0.6 com o atualizador encontrou a v0.5.0 no canal estável e a v1.0.0-rc.1 no canal de pré-lançamentos. A recusa preservou o destino vazio, o download autorizado coincidiu com o DEB publicado e uma segunda tentativa preservou o arquivo existente. A prova de integridade não autentica a identidade do publicador.

## Mudança real no workspace da ADE

O piloto da [#21](https://github.com/PedroLLOliveira/ade-desktop/issues/21) usou uma cópia Git descartável da própria ADE na base `7768949277de8344e0bbd41fdde428465f0ff333`. A mudança cobre um caso da [#19](https://github.com/PedroLLOliveira/ade-desktop/issues/19). Ao abrir **Exportar JSON** em **Fluxos** pelo teclado, o WebKitGTK focava **Fechar**. O campo do caminho pedia foco quando o diálogo ainda estava fechado.

### Decisão e execução

1. Abra a cópia da ADE em um workspace confiável. Rode duas investigações independentes em leitura. A primeira confere os dois campos de `InputPrompt` e a abertura de `Dialog` em `src/ui/common.tsx`. A segunda confere como `tests/canteiro_window.py` abre a exportação. Neste piloto, executores locais controlados leram esses arquivos e produziram as respostas.
2. Crie duas etapas em cópias isoladas. Na transferência v3, revise e envie apenas **Resposta** da investigação de foco para a implementação. Envie apenas **Resposta** da investigação da janela para a etapa de teste. A primeira proposta buscou o atributo HTML `autofocus` depois de abrir o diálogo. A segunda passou a exigir foco no campo, retorno ao botão com Esc e confirmação com Enter.
3. Combine as tentativas em **Revisão → Integrar**. O teste da janela falhou na espera por foco no campo. Na correção, marque explicitamente os campos de texto e foque o campo marcado depois de `showModal()`. Reexecute a etapa de implementação em **Fluxos**. O núcleo reutilizou as duas investigações e a proposta do teste. A nova combinação passou na janela.
4. Com a revisão integrada pronta, altere manualmente a linha de `showModal()` no checkout. Feche e reabra a janela antes de aplicar. Em **Revisão**, abra a mesma tentativa, confira o conflito entre a alteração manual e a proposta e resolva com o conteúdo da combinação testada. Aprove o resultado em separado para o componente e para o teste.
5. Use a operação Git da ADE com revisão do índice antes de confirmar o commit. A árvore aprovada coincidiu com `HEAD^{tree}`, o checkout terminou limpo e os dois arquivos aplicados coincidiram byte a byte com a combinação testada. O commit produzido neste piloto foi `b435af2437b8840976f580ade4431a9677c33e82`, com árvore `86e46f7944233f59f67e46e4d238f5e406503679`.

### Repetir a verificação

O piloto usou Ubuntu 26.04.1, WebKitGTK 2.52.6, Node.js 24.21.0, Rust 1.96.1 e Python 3.14.4. A preparação da cópia Git, das dependências e do build foi feita pelo terminal. Um link simbólico temporário para as dependências apareceu como arquivo novo e ocultou a lista de alterações. Remover o link restaurou a revisão. A verificação das combinações foi registrada pela ação `verify` da CLI. A janela foi usada para revisar o conflito e aplicar os arquivos. O preparo do índice, a prévia e a confirmação do commit passaram pelo núcleo compartilhado.

Com as dependências de desenvolvimento instaladas, execute na raiz do projeto:

```sh
npm run build
node scripts/cargo.mjs build --locked --workspace --features ade-desktop/custom-protocol
ADE_BIN=target/debug/ade ADE_APP=target/debug/ade-desktop \
  xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u tests/canteiro_window.py
```

Para reproduzir a falha, use uma cópia da base e aplique nela apenas a alteração de `tests/canteiro_window.py` do commit do piloto. Depois aplique a alteração de `src/ui/common.tsx` e repita. A validação desta mudança usou a janela Linux e executores locais controlados, sem credenciais de provedores. O roteiro completo de leitores de tela, composição de texto e outros sistemas segue na #19.
## Versão publicada e código local

- A pré-release `1.0.0-rc.1` inclui as mudanças desde a v0.6.0-rc.1. A v0.5.0 continua como versão estável. Confira os cinco manifestos com `npm run check:version`. Consulte também as [instruções para preservar o histórico antes da migração](backup.md).
- A distribuição inclui os instaladores, o SDK, o ZIP das fontes, `distribution.json` e `SHA256SUMS`. Compare a tag e o commit com o manifesto. O SHA-256 permite detectar divergências de conteúdo. Esta pré-release não contém assinaturas de distribuição nem notarização. As [metas de desempenho](desempenho-linux.md) e a validação de [fluxos com provedores externos](fluxo-recuperavel.md) continuam em acompanhamento.
- **Como distinguir as origens:** o pacote publicado instala `/usr/bin/ade-desktop` e `/usr/bin/ade`; o script `./scripts/start-linux.sh` escolhe entre binário local (`artifacts/ade-desktop` ou `target/release/ade-desktop`) e código em desenvolvimento (`npm run desktop`), imprimindo origem, caminho e versão antes de abrir a janela e alertando divergência com os manifestos. Use `--dry-run` para inspecionar e `--dev` para forçar o código em desenvolvimento.

## ADE 0.4.0

A validação em Ubuntu 24.04 amd64 usou a CLI e a janela extraídas do pacote Debian. A tipagem, os 11 testes Vitest, os 17 testes Rust, o Clippy e os nove roteiros na janela Tauri passaram. A suíte incluiu as oito combinações da matriz Claude Code e OpenCode, além de Codex com servidor local, Docker, Dev Containers e OpenSSH. As respostas de IA usadas nessa suíte foram controladas localmente.

O [teste de conversas](../tests/sessions.py) verificou busca com acentos, rascunho em memória, renomeação, fixação, arquivamento e restauração, três opções de transferência e duas permissões em paralelo. O [teste de atualização](../tests/upgrade.py) abriu 152 tentativas gravadas pela CLI 0.2.0 e verificou pesquisa, paginação, configuração, histórico e continuação na 0.4.0.

| Medida no Linux | Projeto de exemplo | Exemplo com 6.000 arquivos adicionais |
| --- | ---: | ---: |
| Abertura com cache aquecido, p95 de 30 aberturas | 1.433 ms | 1.495 ms |
| Memória do aplicativo e da WebView após 60 s, PSS | 161,65 MiB | 162,42 MiB |
| Tecla até duas renderizações, p95 com quatro sessões | 45 ms | 36 ms |

As medidas foram feitas em janela virtual X11 na mesma máquina. O teste de revisão processou 6.000 eventos e 1.000 trechos em 12.000 linhas, com 37 linhas do diff na árvore visual e abertura da revisão em 139 ms. Use [o roteiro de desempenho](../tests/performance.py) para repetir as amostras.

O instalador Windows x64 passou no teste de integridade do 7-Zip. A CLI extraída do instalador passou no teste de portabilidade pelo Wine. A janela e a instalação em Windows nativo ainda precisam de validação. WSL foi testado com um substituto de `wsl.exe`. Esta versão não inclui pacote macOS. Os instaladores não têm assinatura de distribuição.

## Histórico da ADE 0.2.0

O foco da entrega é Linux x86_64. O teste de aceitação executou a CLI e a janela extraídas do pacote Debian em diretórios de dados temporários. As integrações de IA usaram respostas locais controladas. Os testes não medem a qualidade de um modelo comercial e não exigem acesso às contas pessoais do usuário.

| Etapa do plano | Resultado e evidência |
| --- | --- |
| 1. Prova Linux | Pacote Debian, WebKitGTK, editor, PTY, SQLite e oito combinações bem-sucedidas de runtime, ambiente e perfil. [Matriz em JSON](evidencias/matriz.json) |
| 2. Trabalho diário | Dois repositórios Git, duas investigações, decisão manual, falha integrada, troca do executor do cliente, verificação, comentários e aplicação após reinício. [Cenário do contrato](../tests/contract.py) e [teste da janela](../tests/daily.py) |
| 3. Engenharia de IA | Dois agentes configurados pela interface, dois modelos simulados, dois casos com duas versões de prompt, três avaliadores, MCP, delegação e inspeção de regressão. [Laboratório](../tests/lab.py) e [teste do runtime](../tests/models.py) |
| 4. Expansão | Parcial. SSH, Dev Containers, DAP, SDK instalável e instalador Windows foram exercitados no alcance indicado abaixo. Faltam a validação nativa no Windows e macOS e o teste em uma distribuição WSL real |

## Matriz da primeira etapa

A mesma tarefa solicita a leitura de um identificador imprevisível de `contrato.txt`. Cada CLI recebe um diretório pessoal temporário e um servidor de teste em loopback. O servidor só recebe o identificador pelo resultado da ferramenta usada pelo próprio CLI. O teste exige o texto certo, o marcador de perfil correspondente, pelo menos uma chamada de ferramenta e o arquivo original intacto.

| Runtime real | Local sem perfil | Local com perfil | Docker sem perfil | Docker com perfil |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.346 | 398 ms | 341 ms | 541 ms | 487 ms |
| OpenCode 1.19.6 via ACP | 3.293 ms | 3.101 ms | 3.615 ms | 3.341 ms |

Os tempos são observações individuais desta execução. O caso de controle exigiu `offline` em um processo local e terminou bloqueado antes de iniciar o runtime. Uma verificação separada usou Codex CLI 0.177.4 com servidor Responses local, conferiu o ID nativo, a resposta estruturada, 120 tokens informados pelo simulador e o custo desconhecido.

## Desempenho no Linux

A [referência reproduzível no Linux](desempenho-linux.md) registra as amostras, o hardware e a comparação com as metas atuais.

O teste de sessão longa gerou 6.000 eventos e alterou 1.000 trechos num arquivo de 12.000 linhas. A janela manteve 37 linhas de diff na árvore visual. A abertura da revisão levou 184 ms na amostra registrada. [Dados do teste de carga](evidencias/stress.json).

### Observação de arquivos em duas raízes

O observador do Linux registra apenas os diretórios elegíveis. Ele usa as mesmas exclusões padrão de dependências e artefatos da busca e do índice, incluindo `node_modules`, `target`, `dist` e `artifacts`. A busca e o índice também leem as regras de ignore do repositório. Windows e macOS mantêm a observação recursiva nativa e filtram os eventos antes de atualizar a interface.

Abra um arquivo excluído pelo Explorador para acompanhar alterações nesse arquivo. A ADE verifica periodicamente as abas locais em pastas excluídas e nas raízes cuja observação falhou. Para acompanhar uma pasta excluída inteira, adicione-a como raiz do workspace. Se o sistema atingir o limite de observadores, a ADE indica a raiz afetada e orienta a reabertura do workspace. O [teste da janela](../tests/watch_window.py) cobre a atualização de um arquivo excluído aberto e a preservação de um rascunho após uma gravação externa.

O [roteiro de desempenho](../tests/watch_performance.py) cria duas raízes temporárias, copia as dependências do projeto e adiciona 2.000 diretórios sob `target` e `node_modules`. Ele executa `npm run build` da ADE e mede a abertura da janela, o registro dos observadores, a CPU do processo principal e os eventos e atualizações de Git durante o build. A etapa de controle edita um arquivo visível em cada raiz. Execute a partir da raiz do projeto para cada par de binários produzido no mesmo perfil de compilação.

```sh
ADE_APP=target/release/ade-desktop ADE_BIN=target/release/ade \
  xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/watch_performance.py
```

Uma comparação em Ubuntu 26.04.1 x64, kernel 7.0.0-48, Intel Core i5-13420H, Node 24.21.0 e builds de desenvolvimento com Rust 1.96.1 produziu estes resultados.

| Medida | Base `2d25d30` | Observação seletiva |
| --- | ---: | ---: |
| Abertura até o editor aparecer | 1.245 ms | 1.244 ms |
| Registro dos observadores das duas raízes | 100 ms | 52 ms |
| Registros no inotify | 2.781 | 38 |
| CPU da ADE durante o build e a espera de 600 ms | 230 ms | 240 ms |
| Eventos entregues à janela e chamadas de `git status` durante o build | 0 / 0 | 0 / 0 |
| Caminhos entregues e chamadas de `git status` após duas edições de controle | 2 / 1 | 2 / 1 |

A contagem do inotify reflete diretórios registrados. Os eventos da tabela são os que chegaram à janela. A amostra mostrou uma redução de 98,6% nos registros e CPU semelhante durante a compilação do frontend.

## O que foi exercitado

- **Núcleo e interface.** Quinze testes Rust e oito testes Vitest. A verificação de tipos, o Clippy com avisos tratados como erros, rustfmt, Prettier e Ruff passaram. A instalação limpa com o arquivo `package-lock.json` também foi conferida.
- **Sete roteiros de janela.** Abertura e paleta, [tutorial do Órbita com histórico de verificações](../tests/tutorial_window.py), edição com terminal e revisão, cadastro de agentes e fluxos, laboratório com regressão, edição remota com conflito e carga de diff e eventos. O WebKitWebDriver interagiu com janelas Tauri em um monitor virtual X11. As capturas desta documentação foram produzidas nesses roteiros.
- **Sessões e Git.** Worktrees simultâneas, pastas sem Git, buffers com alterações manuais, rejeição de aprovação desatualizada, commit em repositório de teste sem executar hooks, restauração da base original, cancelamento, retenção, recuperação de interrupções e reaproveitamento de etapas.
- **Ferramentas.** TypeScript Language Server 6.1.0 e TypeScript 5.9.3 para símbolos, definição e diagnóstico. GCC e GDB 15.1 via DAP para ponto de parada, pilha, avanço e encerramento. O teste de estabilidade alternou vinte vezes a parada em `main` e uma linha de código. Um servidor MCP de teste verificou chamadas aprovadas e recusadas.
- **Ambientes.** Docker executado sem rede e com montagem de leitura, métricas e encerramento. A CLI Dev Containers 0.92.0 conectou-se a um contêiner Docker temporário já em execução. OpenSSH conectou-se a um servidor AsyncSSH em loopback com chaves efêmeras e validação do host. A suíte inclui observação, edição, conflito e comando sobre os arquivos criados no destino.
- **Windows x64.** Compilação cruzada com o alvo GNU. O NSIS passou pela verificação de integridade com 7-Zip e contém a janela, `bin/ade.exe` e `WebView2Loader.dll`. A CLI extraída do instalador foi executada no Wine 9 com o [teste de portabilidade](../tests/portability.py). A janela WebView2 e a instalação em uma máquina Windows continuam sem teste nativo.
- **Extensões.** O SDK foi empacotado, instalado pelo npm em outra pasta e exercitado por `tests/sdk.py` com os dois executáveis instalados. O pacote local fica em `artifacts/ade-exemplo-adaptadores-1.0.0.tgz`. Nenhum pacote foi enviado a um registro público.

![Comparação entre duas versões e identificação de uma regressão no laboratório](images/lab-results.png)

## Reproduzir as verificações

A [matriz de regressão](../.github/workflows/build.yml) verifica manifestos, tipagem, Vitest e o workspace Rust no Ubuntu x64, Windows x64 e macOS ARM64. No Linux, ela também confere formatação e Clippy, executa os roteiros da janela real sob Xvfb e testa contratos da CLI, SDK, modelos locais, WSL simulado, LSP e GDB/DAP. Nos PRs, Windows x64 e macOS ARM64 geram os instaladores e verificam a CLI e a inicialização com um banco isolado. O job Windows também cobre instalação silenciosa, atualização a partir da v0.4.3 e desinstalação com um projeto descartável. O [roteiro de homologação nativa](homologacao-nativa.md) cobre as etapas interativas e a execução com WSL real.

Em builds com instaladores, os roteiros nativos usam os executáveis extraídos do DEB, NSIS e DMG. Confira o resumo de cada job e o artefato `validation-*` antes de publicar. O relatório JSON registra versão, arquitetura, SHA-256 do instalador e dos executáveis e resultados por revisão. O nome do artefato inclui a tentativa para manter rastreáveis as reexecuções e ajudar a investigar falhas intermitentes.

Os testes da matriz usam projetos temporários e respostas controladas. Para uma validação autenticada opcional, configure o provedor e sua credencial no cofre da ADE em uma máquina de teste. Abra um workspace temporário com dados sintéticos e execute a mesma tarefa de leitura em modo **Somente leitura** no provedor escolhido. Registre o provedor, a versão e o resultado sem incluir credenciais ou transcrições privadas. Os testes de SSH e Docker também têm execução separada, conforme os comandos abaixo.

Na raiz do projeto, use as dependências indicadas no [README](../README.md). Os testes completos de integração utilizam Node 24, Python 3.12, Git, GCC, GDB com DAP, OpenSSH, Xvfb, xauth, WebKitWebDriver e Docker. A CLI de Codex é opcional. Para instalar somente as ferramentas de teste da matriz e do servidor de linguagem, use `npm run prepare:tests`. O script usa a trava em `tests/toolchain/` e cria `.local/tools`.

```sh
npm ci
npm run check
npm test
npm run test:rust
npm run lint:rust
npm run check:format
npm run package:linux
npm run prepare:tests
npm run test:e2e
```

Para testar OpenSSH, instale `asyncssh` em um ambiente Python ou em `.local/testing`. A imagem Docker `node:22-bookworm-slim` precisa estar disponível localmente. A matriz cria a imagem `ade-fixture:local` com os CLIs de teste. A opção `ADE_CODEX=1` requer um executável `codex` no PATH.

```sh
python3 -m pip install --target .local/testing asyncssh==2.24.2
ADE_DOCKER=1 ADE_CODEX=1 npm run test:e2e
npm run test:matrix -- --local
```

Para usar exatamente o conteúdo do instalador e repetir as medições, execute

```sh
dpkg-deb --extract target/release/bundle/deb/ADE_0.2.0_amd64.deb .local/test-deb
export ADE_BIN="$PWD/.local/test-deb/usr/bin/ade"
export ADE_APP="$PWD/.local/test-deb/usr/bin/ade-desktop"
export PATH="$PWD/.local/sysroot/usr/bin:$PATH"
xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u tests/performance.py
ADE_STRESS=1 xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u tests/performance.py
```

## Distribuir

- **Linux.** `npm run package:linux` compila primeiro a CLI e depois a janela, gerando o `.deb` com ambos os executáveis. O script `scripts/start-linux.sh` aceita o binário local sem instalação, exibe origem, caminho e versão comparada aos manifestos, alerta divergências e aceita `--dev` e `--dry-run`.
- **Windows.** Em um host Windows com a cadeia nativa do Tauri, use `npm run package:native`. Para a compilação cruzada em Linux, prepare o alvo Rust `x86_64-pc-windows-gnu`, MinGW-w64 e NSIS e rode `npm run package:windows`. O empacotador do Tauri pode baixar componentes adicionais. [Guia de instaladores Windows do Tauri](https://v2.tauri.app/distribute/windows-installer/).
- **macOS.** O projeto configura o aplicativo e o DMG via `npm run package:native` em macOS. O ambiente Linux desta entrega não dispõe do SDK Apple nem de uma máquina Mac para compilar, assinar, notarizar ou testar esses pacotes.
- **Arquivos de entrega.** O workflow fixa `vX.Y.Z` no commit selecionado de `main` antes de iniciar os builds nativos. O ZIP usa os blobs dessa tag, valida os manifestos extraídos e compara bytes e inventário em duas montagens limpas. A publicação passa por um rascunho cujos ativos são baixados e verificados novamente antes de ficarem públicos.

Para validar um download, coloque todos os ativos em uma pasta vazia e confira a tag e o commit registrados em `distribution.json`:

```sh
git fetch origin tag vX.Y.Z
python3 scripts/assemble-release.py verify --tag vX.Y.Z --commit COMMIT_COMPLETO --output downloads
```

O manifesto registra SHA-256 dos instaladores, do SDK, do ZIP e dos lockfiles. Para comparar duas montagens em runners limpos, confira primeiro a tag, o commit, as versões da cadeia e a lista de ativos. O ZIP da fonte deve coincidir byte a byte. Para os instaladores, compare o inventário extraído com as ferramentas nativas (`dpkg-deb --contents`, `7z l` e `hdiutil attach -readonly`) e registre diferenças de carimbo do formatador ou da futura assinatura. Cada montagem deve validar seus próprios hashes após baixar os ativos.

## Pendências e escopo da comprovação

A execução de `tests/wsl_transport.py` verifica os argumentos e o fluxo de operações por meio de um substituto de `wsl.exe`. O caminho nativo Windows ↔ WSL ainda precisa de validação. Testes de teclado, composição de texto, terminal, cofre de credenciais e atalhos nas WebViews de Windows e macOS dependem dessas plataformas. A integração com um provedor pago e o comportamento com credenciais pessoais não foram testados. A importação da estrutura real do `stack-docs` permanece condicionada a uma cópia autorizada, como previsto no [plano](plano-tecnico.md). A publicação externa e a assinatura dos instaladores ficam fora desta entrega local.


## Editor, servidores e terminal em várias raízes

Em **Problemas**, o número e o nome da raiz distinguem arquivos de mesmo caminho. Ao trocar de ambiente, a lista passa a mostrar os diagnósticos daquele ambiente. Para reabrir o servidor da raiz atual sem fechar os outros, selecione o arquivo, abra a paleta com **Ctrl K** e escolha **Reiniciar servidor de linguagem**. A ADE sincroniza o conteúdo que está no editor, inclusive um rascunho ainda não gravado. Se a ferramenta estiver ausente, confira o comando do ambiente em **Configurações → Adaptadores** e instale a dependência nesse ambiente. Adaptadores desativados precisam de ativação explícita.

A verificação local em Ubuntu 24.04 x64 usou TypeScript Language Server 6.1.0, TypeScript 5.9.3, GCC e GDB 15.1. A janela roda sob WebKitGTK 2.52.6 em Xvfb. Os jobs nativos de distribuição registram a revisão e os hashes dos executáveis em `distribution.json`. Ao validar um instalador, a matriz usa os binários extraídos do pacote.

| Roteiro | Onde executar | O que conferir |
| --- | --- | --- |
| [Terminal](../tests/terminal_native.py) | Linux, Windows e macOS | `checks.terminal` valida um comando com processo filho, o tamanho observado pelo programa após a mudança para 108 × 27, o encerramento dos três processos e a rejeição de entradas tardias |
| [Janela](../tests/tools_window.py) | Linux, Xvfb | `checks.editorTools` testa dois arquivos `main.ts`, alterações em memória e em disco, navegação a partir de um diagnóstico, reinício de um servidor e duas sessões GDB com paradas diferentes enquanto os servidores continuam ativos |
| [Protocolos](../tests/protocols.py) | Linux | Diagnósticos e definição por raiz, comando ausente, revogação de confiança em outra instância, DAP com e sem parada em `main`, rejeição da sessão antiga e de comandos de outra raiz |

Para reproduzir, instale as ferramentas de validação listadas acima, rode `npm run prepare:tests` e aponte `ADE_APP` e `ADE_BIN` para a janela e a CLI da mesma compilação. O teste de terminal precisa apenas da CLI e do Python. A validação completa do Linux pode ser executada com `ADE_TEST_NATIVE_TOOLS=1 python3 tests/distribution.py --installer 'caminho/relativo/*.deb' --report .local/validation/distribution.json`. A matriz de terminal em três sistemas não implica cobertura dos depuradores no Windows ou no macOS.
