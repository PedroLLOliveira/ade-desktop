# ADE Desktop

Ambiente de desenvolvimento para editar código, abrir terminais, executar agentes e revisar as mudanças no mesmo lugar. O aplicativo usa Tauri 2, Rust, SQLite, React, TypeScript, CodeMirror 6 e xterm.js. A interface fica embarcada no executável e abre sem cadastro, API ou agente configurado.

![Editor da ADE no Linux com a biblioteca Órbita](docs/images/workspace.png)

## Abrir no Linux

Os pacotes de distribuição ficam em [Releases](https://github.com/PedroLLOliveira/ade-desktop/releases). Em um clone local, siga as instruções de compilação abaixo ou use a pasta `artifacts/` se já tiver gerado os pacotes. Para iniciar na raiz do projeto, execute

```sh
./scripts/start-linux.sh
```

Também pode usar `npm start` ou abrir `artifacts/ade-desktop`. O script adiciona as ferramentas opcionais do projeto ao fim do PATH e usa o executável local mais recente. Se não houver um executável, inicia o modo de desenvolvimento. A instalação via `.deb` fornece `/usr/bin/ade-desktop`, `/usr/bin/ade` e um atalho no menu de aplicativos.

O executável Linux requer as bibliotecas de execução GTK 3 e WebKitGTK 4.1. O pacote foi gerado no Ubuntu 24.04 amd64. A seção [Distribuição e testes](docs/validacao.md) detalha o que foi verificado em cada sistema. Os instaladores desta entrega não têm assinatura de distribuição.

## Uma primeira mudança sem chave de API

Use Node.js para o exemplo. A tarefa é determinística e roda localmente. Nenhum comando do projeto é ativado ao abrir a pasta.

1. Na tela inicial, escolha **Explorar projeto de exemplo**. O Órbita fica em uma pasta da ADE e volta a abrir com suas alterações.
2. Veja `src/orbita.mjs`, `docs/contrato.md` e `.ade/demo.mjs`. Abra **Configurações → Workspace → Arquivo versionável**. Clique em **Importar e revisar** e confira `.ade/config.json`. Aplique a configuração no exemplo.
3. Use **Ctrl L** para criar uma tarefa. Escolha **Órbita · Testes de limite**, **Contrato orbital**, **Local** e **Cópia isolada**. Digite **Teste uma altitude negativa**.
4. Em **Ver contexto**, confira os dois documentos do perfil. Autorize o projeto se concordar com os comandos e execute a tarefa. Quando o perfil pedir `node --test`, escolha **Permitir uma vez**.
5. Em **Revisão**, confira os quatro testes e o arquivo novo `tests/limites.test.mjs`. Confira os trechos selecionados, revise a proposta e aplique. O arquivo chega à pasta original depois dessa confirmação.
6. Abra o terminal e rode `node --test` para conferir a sua cópia. O exercício preserva um arquivo de teste existente.

## Trabalhar em um projeto seu

- **Editor** — abra uma ou várias pastas. Use as barras laterais para buscar, acompanhar Git, depurar e começar tarefas. A raiz e o ambiente ativos aparecem na barra inferior. A indexação opcional de nomes fica em **Configurações → Workspace**.
- **Agentes e perfis** — crie um agente pelo formulário ou JSON. Em separado, defina instruções, documentos, skills, restrições e verificações do perfil. A prévia de contexto mostra versões e capacidades antes de executar.
- **Execuções** — inspecione a conversa, as ferramentas, os artefatos e as autorizações. Você pode cancelar, reproduzir, transferir contexto ou retomar uma sessão quando o runtime oferecer esse recurso.
- **Revisão** — compare arquivos e trechos, comente uma versão, rode verificações e integre tentativas de várias raízes. Se houver um buffer modificado, revise a mesclagem de três vias. Salve o buffer para gravar o resultado.
- **Fluxos** — monte etapas com dependências, condições, aprovações e limites. Ao refazer uma etapa, compare o que mudou e veja os resultados reaproveitados.
- **Laboratório de IA** — salve versões de um prompt com `{{entrada}}`, cadastre casos e compare os mesmos casos entre agentes. Abra os detalhes para investigar uma regressão pela justificativa e pelas execuções.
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
| `npm run package:linux` | `target/release/ade-desktop`, `target/release/ade` e `target/release/bundle/deb/` |
| `npm run package:windows` | Compilação cruzada Linux → Windows GNU x64 com MinGW-w64 e NSIS |
| `npm run package:native` | No Windows gera NSIS. No macOS prepara app e DMG |
| `npm run package:sdk` | Pacote de exemplos instalável na pasta `artifacts/` |
| `npm run check` · `npm test` | Tipagem e testes da interface |
| `npm run test:rust` · `npm run lint:rust` | Suíte Rust e Clippy |

## Para aprofundar

- [Plano técnico original](docs/plano-tecnico.md) e [critérios de entrega, medições e limitações](docs/validacao.md)
- [Arquitetura, API da CLI, persistência e segurança](docs/arquitetura.md)
- [Integrações com agentes, modelos, MCP, LSP, DAP e ambientes](docs/adaptadores.md)
- [Projeto Órbita](examples/orbita/README.md) e [SDK por processo](examples/sdk/README.md)
- [Cenário executável com dois repositórios e troca do executor do cliente](tests/contract.py)
