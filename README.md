# ADE Desktop

Ambiente de desenvolvimento para editar código, abrir terminais, executar agentes e revisar as mudanças no mesmo lugar. O aplicativo usa Tauri 2, Rust, SQLite, React, TypeScript, CodeMirror 6 e xterm.js. A interface fica embarcada no executável e abre sem cadastro, API ou agente configurado.

![Editor da ADE no Linux com a biblioteca Órbita](docs/images/workspace.png)

**[Versão estável (v0.5.0)](https://github.com/PedroLLOliveira/ade-desktop/releases/tag/v0.5.0)** · [Todas as releases](https://github.com/PedroLLOliveira/ade-desktop/releases) · [Pendências do projeto](https://github.com/PedroLLOliveira/ade-desktop/issues) · [Validação da versão](docs/validacao.md)

## Abrir no Linux

### Instalar a v0.5.0

No Ubuntu amd64, baixe `ADE_0.5.0_amd64.deb` e `SHA256SUMS` na mesma pasta (ou substitua pela versão escolhida em [Releases](https://github.com/PedroLLOliveira/ade-desktop/releases)). Confira o resultado da primeira linha antes de instalar.

```sh
grep '  ADE_0.5.0_amd64.deb$' SHA256SUMS | sha256sum --check -
sudo apt install ./ADE_0.5.0_amd64.deb
```

Abra **ADE** no menu de aplicativos ou execute `ade-desktop`. A instalação via `.deb` fornece `/usr/bin/ade-desktop`, `/usr/bin/ade` e um atalho no menu de aplicativos.

### Usar uma pré-release da v1

Escolha a pré-release publicada mais recente em [Releases](https://github.com/PedroLLOliveira/ade-desktop/releases) e baixe o instalador para Linux x64, Windows x64 ou macOS ARM64. Confira o SHA-256 e siga o [guia de instalação](docs/instalacao.md). Os pacotes estão sem assinatura de distribuição e o DMG está sem notarização. Se já usa a ADE, feche o aplicativo e [preserve o histórico](docs/backup.md) antes de atualizar.

Para começar sem chave de API, escolha **Experimentar o ADE sem chave**. O guia do Órbita mostra como editar um arquivo, executar uma tarefa numa cópia isolada, revisar a proposta e rodar os testes no terminal. A janela e a CLI compartilham o histórico. Confira a versão com `ade --version` ou na barra inferior da janela.

### Código local deste repositório

Confira a versão local registrada nos cinco manifestos com `npm run check:version`. Em um clone local, siga as instruções de compilação abaixo ou use a pasta `artifacts/` se já tiver gerado os pacotes. Para iniciar na raiz do projeto, execute:

```sh
./scripts/start-linux.sh
```

Também pode usar `npm start` ou abrir `artifacts/ade-desktop`. O script adiciona `.local/bin` ao fim do `PATH` e usa o executável local mais recente (`artifacts/ade-desktop` ou `target/release/ade-desktop`); se não houver um executável, inicia o modo de desenvolvimento (`npm run desktop`). Ao iniciar, ele exibe origem, caminho, versão do binário e versão dos manifestos, e alerta caso o binário local difira do código atual. Use `./scripts/start-linux.sh --dev` para forçar o código em desenvolvimento e `./scripts/start-linux.sh --dry-run` para inspecionar a seleção sem abrir a janela.

O executável Linux requer as bibliotecas de execução GTK 3 e WebKitGTK 4.1. O pacote foi gerado no Ubuntu 24.04 amd64. A seção [Distribuição e testes](docs/validacao.md) detalha o que foi verificado em cada sistema. Os instaladores desta entrega não têm assinatura de distribuição.

## Uma primeira mudança sem chave de API

Na tela inicial, escolha **Experimentar o ADE sem chave**. O Órbita usa um roteiro fixo, com Node.js no `PATH`. Abrir a pasta mostra o código e o guia. A execução começa após sua confirmação.

Na primeira abertura, a ADE registra os agentes, o perfil e o fluxo **Canteiro de Obras · Órbita**. No **Roteiro do Órbita**, escolha **Preparar tarefa local**. O ADE seleciona o agente Órbita, o perfil Contrato orbital e a cópia isolada. Em **Ver contexto**, confira os documentos, decida se confia no projeto e inicie a tarefa. A verificação `node --test` pede autorização durante a execução.

O guia acompanha o ajuste em uma nova tentativa, a correção a partir de um comentário, a aprovação e o teste no terminal. A etapa atual e as alterações são preservadas ao reabrir o Órbita. Veja os comandos e as etapas no [README do exemplo](examples/orbita/README.md).

## Trabalhar em um projeto seu

- **Editor** — abra uma ou várias pastas. Use as barras laterais para buscar, acompanhar Git, depurar e começar tarefas. A raiz e o ambiente ativos aparecem na barra inferior. A indexação opcional de nomes fica em **Configurações → Workspace**.
- **Agentes e perfis** — crie um agente pelo formulário ou JSON. Em separado, defina instruções, documentos, skills, restrições e verificações do perfil. A prévia de contexto mostra versões e capacidades antes de executar.
- **Execuções** — inspecione a conversa, as ferramentas, os artefatos e as autorizações. Você pode cancelar, reproduzir, transferir contexto ou retomar uma sessão quando o runtime oferecer esse recurso.
- **Revisão** — compare arquivos e trechos, comente uma versão, rode verificações e integre tentativas de várias raízes. Se houver um buffer modificado, revise a mesclagem de três vias. Salve o buffer para gravar o resultado.
- **Fluxos** — monte etapas com dependências, condições, aprovações e limites. Ao refazer uma etapa, compare o que mudou e veja os resultados reaproveitados.
- **Laboratório de IA** — salve versões de um prompt com `{{entrada}}`, cadastre casos e compare os mesmos casos entre agentes. Abra os detalhes para investigar uma regressão pela justificativa e pelas execuções. No código da `main`, [importe um trace OTLP JSON](docs/traces.md) e transforme uma operação com erro em um caso de teste.
- **Configurações** — escolha ambientes, provedores, adaptadores, limites e retenção. A configuração ativa fica no banco local. **Gravar configuração** cria a versão para Git. **Importar e revisar** permite decidir quando ativar um arquivo recebido.

### Atalhos principais

| Atalho | Ação |
| --- | --- |
| `Ctrl K` · `Ctrl /` | Paleta de comandos · lista de atalhos |
| `Ctrl O` · `Ctrl P` | Abrir pasta · localizar arquivo |
| `Ctrl N` · `Ctrl S` · `Ctrl W` | Novo arquivo · salvar · fechar aba |
| `Ctrl Shift S` · `Ctrl Shift T` · `Ctrl G` | Salvar tudo · reabrir aba · ir para linha |
| `Ctrl I` · `Ctrl Alt L` | Enviar seleção ao agente · alternar o painel do agente |
| `Ctrl Shift F` · `Ctrl Shift G` | Buscar conteúdo · Git e histórico |
| `Ctrl \` · `Alt Z` | Dividir o editor · quebra de linha |
| `Ctrl Shift O` · `F12` | Símbolos · definição via LSP |
| `Ctrl L` · `Ctrl Enter` | Nova tarefa · executar no campo da tarefa |
| `Ctrl ,` | Configurações |

## Editar uma seleção

Selecione código em um arquivo local e use **Ctrl I**. A tarefa recebe o texto selecionado, inclusive edições ainda não salvas. Confira o agente, os documentos e as ferramentas em **Ver contexto**. O modo de leitura ainda permite que um agente com acesso a arquivos consulte o projeto. Na resposta, abra **Comparar trecho**, edite a proposta e escolha **Substituir no editor**. A ADE confere se o conteúdo do editor continua igual ao do pedido. Use **Ctrl S** para gravar.

## Organizar conversas e transferir trabalho

Em **Execuções**, busque pelo título, pedido, agente, runtime, identificador ou resumo. A busca considera as tentativas antigas. Abra o contador de tentativas para consultar cada uma. Você pode renomear, fixar ou arquivar uma conversa encerrada. Use o filtro **Arquivadas** para restaurar. Enquanto o projeto permanece aberto, cada tentativa preserva em memória o texto que você está escrevendo.

![Histórico de tentativas da mesma conversa no painel de execuções](docs/images/conversas.png)

- **Autorizações** na barra inferior leva à próxima solicitação pendente. A decisão vale apenas para aquele pedido. As aprovações de etapas ficam em **Fluxos**.
- **Transferir** abre uma nova tarefa. Escolha quanto compartilhar da tentativa anterior e use **Ver contexto** antes de executar. A opção **Somente resposta** exclui o pedido, o patch e as verificações anteriores da transferência. A resposta pode conter código e o novo agente pode ter acesso a documentos e ferramentas próprios.
- **Retomar** usa o histórico do executor original quando há suporte. Para limitar os dados enviados, use **Transferir**. Em um fluxo, cada etapa também pode escolher o que recebe das dependências.

## Conectar um agente

Claude Code, Codex e OpenCode usam os executáveis e a autenticação do ambiente selecionado. O **Runtime ADE** aceita provedores compatíveis com Chat Completions. O endereço local inicial é `http://127.0.0.1:11434/v1`. O servidor e o modelo precisam estar disponíveis. Para um serviço externo, informe uma URL HTTPS e uma referência de credencial. Salve o segredo pelo cofre da aplicação. Veja [Adaptadores, ferramentas e ambientes](docs/adaptadores.md).

**Antes de confiar em uma pasta**, confira comandos, configurações, executáveis e endpoints. Um processo local herda o acesso da sua conta. A cópia isolada separa alterações no código. Para restringir o processo e a rede, use uma imagem Docker de confiança e as políticas correspondentes. Confira os arquivos anexados antes de iniciar um agente ou enviar contexto. [Dados, permissões e recuperação](docs/arquitetura.md#dados-e-limites).

## Compilar a partir do código-fonte

Use Git, Rust com Cargo e Node.js com npm. A referência testada usa Rust 1.96 e Node 24. A compilação nativa requer as [dependências da plataforma para Tauri 2](https://v2.tauri.app/start/prerequisites/). No Linux, inclua os cabeçalhos de D-Bus e os componentes de Secret Service. Em Ubuntu amd64 com o ambiente gráfico e as ferramentas de compilação já disponíveis, `npm run bootstrap:ubuntu` pode baixar e extrair cabeçalhos e WebDriver em `.local/` sem instalar pacotes globalmente.

```sh
npm ci
npm run desktop
```

O comando `npm run dev` inicia apenas o servidor Vite. Para usar arquivos, processos e o banco de dados, rode o aplicativo pelo Tauri.

| Comando | Saída |
| --- | --- |
| `npm run check:version` | Confere a versão nos cinco manifestos do projeto |
| `npm run package:linux` | `target/release/ade-desktop`, `target/release/ade` e `target/release/bundle/deb/` |
| `npm run package:windows` | Compilação cruzada Linux → Windows GNU x64 com MinGW-w64 e NSIS |
| `npm run package:native` | No Windows gera NSIS. No macOS prepara app e DMG |
| `npm run package:sdk` | Pacote de exemplos instalável na pasta `artifacts/` |
| `npm run check` · `npm test` | Tipagem e testes da interface |
| `npm run test:rust` · `npm run lint:rust` | Suíte Rust e Clippy |

## Desenvolver a ADE com a própria ADE

Abra este repositório, revise [a configuração do projeto](.ade/config.json) e importe-a em **Configurações → Workspace**. Selecione **ADE · Preparar versão**, o perfil **ADE Desktop** e uma cópia isolada. O pedido `conferir` verifica cinco manifestos com Node.js, sem chamar um modelo. O pedido `preparar X.Y.Z` propõe uma versão. Confira o diff e execute `node scripts/versions.mjs` na revisão antes de aplicar as mudanças. O agente **ADE · Desenvolvimento** usa o Codex configurado no computador e pode consumir a cota da conta.

## Para aprofundar

- [Plano técnico original](docs/plano-tecnico.md) e [critérios de entrega, medições e limitações](docs/validacao.md)
- [Arquitetura, API da CLI, persistência e segurança](docs/arquitetura.md)
- [Integrações com agentes, modelos, MCP, LSP, DAP e ambientes](docs/adaptadores.md)
- [Projeto Órbita](examples/orbita/README.md) e [SDK por processo](examples/sdk/README.md)
- [Cenário executável com dois repositórios e troca do executor do cliente](tests/contract.py)

## Licença

A ADE Desktop e o SDK usam [Apache-2.0](LICENSE). Consulte os [avisos de distribuição](NOTICE) e o [inventário de componentes de terceiros](docs/inventario-de-licencas.md).
