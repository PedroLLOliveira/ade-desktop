# ADE desktop para engenharia de software e IA

Proposta de produto e arquitetura · 13 de dezembro de 2026 · Linux x86_64 primeiro, Windows e macOS na sequência

## Decisão de produto

O engenheiro abre um workspace, edita o código, define agentes, conecta ferramentas e decide como cada tarefa vai rodar. Pode trabalhar manualmente, conversar com uma sessão, delegar uma investigação isolada ou executar um fluxo com dependências. O workspace abre mesmo quando nenhum agente está configurado.

A primeira entrega precisa provar que se pode trocar o agente executor, a configuração de engenharia e o ambiente de execução de forma independente. O critério de qualidade é conseguir entender, interromper, alterar, verificar e aproveitar o trabalho feito em cada etapa.

### Quatro escolhas independentes

| Escolha | Responsabilidade | Exemplos |
|---|---|---|
| Workspace e ambiente | Raízes, sistema de arquivos, processos, ferramentas de build e serviços | Pasta simples, monorepo, vários repositórios, host local, Dev Container, SSH, WSL |
| Configuração de engenharia | Instruções, skills, fontes de contexto, políticas e verificações, por projeto ou tarefa | Sem perfil, stack-docs, regras pessoais, pacote de outra equipe |
| Runtime de agente | Loop de execução, comunicação com o modelo e ferramentas, delegação nativa | Claude Code, Codex, OpenCode, agente próprio |
| Provedor e modelo | Inferência e recursos disponíveis | API comercial, endpoint interno, modelo local |

Usamos “harness” em dois sentidos que precisam de contratos distintos. O pacote de engenharia expressa como a equipe trabalha. O runtime executa o ciclo do agente. Um repositório de documentação pode ser uma fonte do pacote. Um CLI também pode trazer um harness completo, com regras próprias, ferramentas e autenticação. A ADE mostra quais opções cada runtime aceita. A troca de modelo dentro de um CLI depende da API que ele oferece.

## Experiência de trabalho

- **Workspace** com múltiplas raízes, busca, abas e painéis divididos, navegação por teclado, paleta de comandos, terminais por ambiente e operações de Git. Um projeto conserva layout, sessões e perfis.
- **Agentes** com editor de configuração, formulário e arquivo versionável sincronizados. Criar um perfil, verificar quais ferramentas ele vê, simular a composição de contexto e executar uma tarefa de teste sem sair da aplicação.
- **Execuções** com lista de tarefas e árvore de sessões. Mostrar dependências, atividade, arquivos tocados, pedidos de autorização, falhas e artefatos. Cada sessão tem conversa própria. A pessoa pode redirecionar, cancelar, inspecionar e retomar quando o adaptador oferecer suporte.
- **Revisão** com diff por arquivo e trecho, comentários vinculados à versão, testes, edição manual e aplicação seletiva. Alterações em buffers ainda não salvos entram em uma comparação de três vias antes de qualquer sobrescrita.
- **Laboratório de IA** com versões de prompts, conjuntos de casos, avaliadores por comando ou modelo, comparação entre execuções, latência, uso de ferramentas, tokens e custo. Reaproveitar sessões como casos de regressão após revisão e remoção de dados sensíveis.

### Exemplo de uma tarefa

O engenheiro abre uma API e um cliente no mesmo workspace. Define o contrato de saída esperado, seleciona o perfil da equipe e inicia duas investigações em paralelo, uma por projeto. Um agente lê o fluxo da API e outro procura consumidores do contrato. O engenheiro pode editar a proposta de contrato antes da implementação.

Depois da decisão, dois executores trabalham em cópias independentes. A ADE monta a revisão integrada e executa testes de contrato nessa combinação. O revisor recebe o diff, o contrato e as falhas relevantes. Se o cliente falhar, o engenheiro pode trocar apenas o agente responsável pelo cliente e enviar a ele esses artefatos. Um novo teste integrado valida a combinação atualizada. O histórico conserva as duas tentativas.

## Arquitetura proposta

| Módulo | Contrato |
|---|---|
| Aplicativo desktop | Tauri 2, Rust e TypeScript. UI embarcada localmente. Editor CodeMirror 6 e terminal xterm.js ligado a um pseudoterminal real. |
| Núcleo local | Biblioteca Rust com API de comandos e eventos para UI, CLI e automações. SQLite para estado, fila e referências a artefatos. Arquivos grandes ficam fora do banco. |
| Execução em outros ambientes | Adaptador que oferece leitura, escrita, observação de arquivos, processos, PTY, cancelamento e conversão de caminhos. Um processo auxiliar próximo ao workspace atende ambientes remotos. |
| Orquestrador | Resolve dependências, controla concorrência, recursos, permissões, tentativas, checkpoints e integração de resultados. |
| Adaptadores de agentes | ACP como primeira integração. Usar interfaces nativas quando oferecem recursos adicionais. Um CLI sem eventos estruturados funciona em terminal com visibilidade limitada. |
| Runtime próprio | Loop mínimo para APIs de modelos, com streaming, ferramentas, histórico, seleção de contexto, orçamento e verificação. Permite criar agentes diretamente na ADE e escolher o provedor. |
| Ferramentas e contexto | Cliente MCP, leitores de documentos, skills, busca textual, símbolos via LSP e indexação opcional por workspace. |
| Extensões | Contratos versionados por processo, com protocolo documentado, registro de capacidades e escopo de acesso. Permitem novos provedores e ambientes sem recompilar o editor. |

O caminho normal de uma ação é interface → comando do núcleo → validação de capacidades → execução no ambiente escolhido → evento persistido → atualização da interface. A interface só mantém em memória a janela de eventos em uso.

### Agentes e subagentes

**Agentes gerenciados pela ADE.** O engenheiro define nome, papel, runtime, modelo quando selecionável, prompt, regras, ferramentas, fontes de contexto, permissões, limites, delegações permitidas e formato de saída. Uma sessão gerenciada pode iniciar outra com runtime diferente por uma ferramenta de delegação da ADE, se o agente chamador puder acessá-la. O orquestrador também pode iniciar as etapas diretamente. O filho recebe os dados necessários para sua etapa e permissões limitadas pelas do pai e do workspace.

**Subagentes internos.** O runtime que os cria determina a visibilidade. A interface identifica o que foi observado e quais ações são suportadas. O ACP permite expor sessões filhas opcionalmente. Se o runtime só devolver um relatório agregado, o usuário verá esse relatório. Para controle independente, o engenheiro escolhe sessões gerenciadas pela ADE desde o início. [ACP e subagentes](https://agentclientprotocol.com/protocol/v1/subagents)

**Fluxos.** Suportar execução manual, delegação dinâmica e grafo versionado de etapas. Um grafo define entradas, saídas, dependências, condições, paralelismo e aprovação opcional. Validar ciclos antes da execução. Repetições automáticas de requisições após HTTP 429 usam limites explícitos de tentativas, tempo e gasto. Falhas de etapa exigem revisão antes de repetir o trabalho. Permitir reexecutar uma etapa e invalidar apenas os resultados dependentes cujas entradas mudaram.

### Portabilidade e confiabilidade

1. Negociar no início suporte a cancelamento, mensagens durante execução, histórico, troca de modelo, ferramentas, aprovações, arquivos, uso e subagentes. Registrar recursos disponíveis, indisponíveis e desconhecidos. Bloquear a execução se faltar uma restrição obrigatória. [Inicialização do ACP](https://agentclientprotocol.com/protocol/v1/initialization)
2. Para trocar de runtime, criar outra sessão com objetivo, decisões, contexto selecionado, base do código, patch e resultados de testes. Guardar separadamente o ID nativo de retomada. O novo runtime recebe um registro explícito do trabalho anterior.
3. Usar worktree por tarefa que escreve em Git quando houver concorrência. Permitir checkout atual por escolha explícita. Em pasta sem Git, usar cópia de trabalho e comparar hashes antes de aplicar. Para vários repositórios, registrar uma base por raiz e apresentar conflitos por projeto.
4. Identificar cada tentativa e cada operação externa. Após falha, reconciliar processos, commits e efeitos conhecidos antes de repetir. Aprovações de publicação ficam vinculadas ao conjunto exato de alterações.
5. Mostrar ao engenheiro o contexto composto, origem e versão de cada documento. Carregar índices e metadados primeiro. Anexar conteúdo selecionado sob demanda. Versionar regras em Git ou registrar hash para arquivos avulsos. Uma nova configuração vale para próximas execuções ou após recarga explícita.
6. Permitir editar configurações e criar integrações pela interface ou por arquivos locais. Guardar credenciais no cofre do sistema e versionar apenas referências. Tratar hooks de repositórios como código executável. Usar isolamento real do processo quando a política exigir restrições de disco ou rede. Um worktree separa mudanças de código.
7. Registrar comandos, entradas autorizadas, ferramentas, patches, tempos e custos informados. Marcar dados ausentes como desconhecidos. Oferecer retenção por workspace e exportação com revisão. A reprodução recupera as entradas e o ambiente conhecido, sujeita à variabilidade do modelo.

## Escolha do editor

| Opção | O que aproveitamos | Trabalho que permanece |
|---|---|---|
| Tauri 2 + CodeMirror 6 | Desktop próprio, componentes sob demanda e liberdade de layout | Construir abas, integração com LSP, Git, depuração, extensões e atalhos |
| Eclipse Theia | Plataforma de IDE extensível, Monaco, integração com extensões e Theia AI | Selecionar módulos, adaptar a experiência de orquestração e medir o custo do conjunto |
| Code OSS ou extensão para VSCodium | Workbench maduro e recursos de IDE disponíveis cedo | Uma distribuição própria exige acompanhar o upstream. A extensão segue os pontos de extensão do host. Validar disponibilidade e licenças via Open VSX ou distribuição própria. |

Para conciliar leveza e autonomia de interface, recomendo testar Tauri e CodeMirror na primeira entrega funcional. Se o trabalho diário exigir depuração avançada e uma coleção de extensões do ecossistema VS Code já no lançamento, testar Theia com essa coleção antes de construir equivalentes. VSCodium é uma distribuição do Code OSS. O Marketplace da Microsoft tem restrições para produtos derivados. [VSCodium](https://vscodium.com/) · [FAQ da Microsoft](https://code.visualstudio.com/docs/supporting/faq) · [Eclipse Theia](https://theia-ide.org/docs/faq/)

### Desempenho como critério de decisão

Metas iniciais para Linux x86_64, a calibrar em máquina de referência. São objetivos de engenharia sem medição nesta etapa.

| Medida | Meta preliminar | Método |
|---|---|---|
| Abertura com cache aquecido | p95 até 2 s | 30 aberturas até o editor aceitar entrada |
| Memória em repouso | Até 300 MiB de PSS agregado | Somar app, WebView e auxiliares da ADE, com um arquivo aberto após 60 s |
| Digitação com quatro sessões emitindo eventos | p95 até 50 ms | Medir da tecla até renderização, com playback do mesmo fluxo |
| Custo externo | Reportar por processo | Medir separadamente LSP, CLIs, modelos locais e containers e exibir também o total da sessão |

Usar o mesmo repositório e hardware em todas as opções. Repetir a medição com projeto grande, diff extenso e sessão longa. Carregar servidores de linguagem, adaptadores e indexadores sob demanda. Virtualizar listas, agrupar eventos e limitar buffers. Conferir compatibilidade de atalhos, composição de texto e terminal nas WebViews de cada sistema.

## Ordem de entrega

| Etapa | Entregável | Critério de saída |
|---|---|---|
| 1. Prova de arquitetura Linux | App empacotado, editor, PTY, histórico, dois runtimes, ambiente local e container | Rodar a mesma tarefa de leitura nas oito combinações de dois runtimes (Claude Code e OpenCode), dois ambientes e dois perfis, incluindo um vazio. Registrar bloqueios de capacidade. |
| 2. Trabalho diário | Busca, LSP, Git, diff, testes, sessões paralelas, editor de agentes, cancelamento e recuperação | Desenvolver uma mudança com dois agentes e intervenção manual. Recuperar o estado após reinício e validar o patch. |
| 3. Engenharia de IA | Runtime próprio, endpoints locais e remotos, MCP, fluxos versionados, avaliação e comparação | Construir dois agentes com modelos diferentes dentro da ADE, avaliar ambos nos mesmos casos e investigar uma regressão pela execução registrada. |
| 4. Expansão | SSH, WSL, depuração via DAP, SDK de adaptadores, distribuição Windows e macOS | Concluir o fluxo de edição, execução, verificação e retomada nos três sistemas e publicar um adaptador sem modificar o núcleo. |

O protótipo 0.1 serve de referência para testes de Git, snapshots, aprovação e cancelamento. Os vínculos fixos com Claude e stack-docs passam a integrações opcionais. A estrutura real do stack-docs ainda precisa ser validada. A futura importação deve ser testada com uma cópia autorizada.

## Referências de implementação

- [Tauri e WebViews por sistema](https://v2.tauri.app/reference/webview-versions/) · [CodeMirror](https://codemirror.net/docs/ref/) · [xterm.js](https://xtermjs.org/)
- [LSP](https://microsoft.github.io/language-server-protocol/) · [DAP](https://microsoft.github.io/debug-adapter-protocol/) · [Dev Containers](https://containers.dev/overview)
- [Zed e agentes externos](https://zed.dev/docs/ai/external-agents) · [OpenCode e ACP](https://opencode.ai/docs/cli/acp/) · [OpenCode e perfis](https://opencode.ai/docs/agents/)
- [Agent Skills](https://agentskills.io/specification) · [MCP e ferramentas](https://ts.sdk.modelcontextprotocol.io/v2/clients/calling) · [Theia AI](https://theia-ide.org/docs/theia_ai/)
