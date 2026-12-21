# Arquitetura e operação

A interface e a CLI usam a mesma biblioteca Rust. Uma tarefa identifica o workspace, a raiz, o ambiente, o perfil opcional, o agente e o runtime. O Runtime ADE aceita a seleção independente de provedor e modelo. Um CLI pode controlar essas escolhas internamente. A composição informa o que cada integração aceita.

## Componentes

| Caminho | Responsabilidade |
| --- | --- |
| [src-tauri](../src-tauri/src/main.rs) | Janela Tauri, diálogos nativos, comando `dispatch` e eventos `ade:*` |
| [src](../src/App.tsx) | React, estado no Zustand, CodeMirror 6, terminal xterm.js, páginas carregadas sob demanda |
| [ade-cli](../crates/ade-cli/src/main.rs) | Cliente de uma chamada, servidor JSONL e processo auxiliar para ambientes remotos |
| [api.rs](../crates/ade-core/src/api.rs) e [types.rs](../crates/ade-core/src/types.rs) | Validação e despacho das ações, tipos persistidos e limites de configuração |
| [store.rs](../crates/ade-core/src/store.rs) e [schema.sql](../crates/ade-core/src/schema.sql) | SQLite em WAL, workspaces, estado, execuções, eventos paginados e comentários |
| [files.rs](../crates/ade-core/src/files.rs) e [index.rs](../crates/ade-core/src/index.rs) | Resolução de caminhos, gravação atômica, busca e índice opcional de nomes |
| [context.rs](../crates/ade-core/src/context.rs) e [runtime](../crates/ade-core/src/runtime) | Ferramentas efetivas, documentos, capacidades, ACP, executáveis, MCP e cliente de modelos |
| [jobs.rs](../crates/ade-core/src/jobs.rs) e [flow.rs](../crates/ade-core/src/flow.rs) | Fila compartilhada, tentativas, dependências, autorizações e cancelamento |
| [snapshot.rs](../crates/ade-core/src/snapshot.rs), [integrate.rs](../crates/ade-core/src/integrate.rs) e [git.rs](../crates/ade-core/src/git.rs) | Área de trabalho por tentativa, comparação, combinação, aplicação e commit local |
| [process.rs](../crates/ade-core/src/process.rs), [terminal.rs](../crates/ade-core/src/terminal.rs) e [remote.rs](../crates/ade-core/src/remote.rs) | Processos, pseudoterminais, transportes e auxiliar de arquivos |
| [protocol.rs](../crates/ade-core/src/protocol.rs), [evaluation.rs](../crates/ade-core/src/evaluation.rs) e [resources.rs](../crates/ade-core/src/resources.rs) | LSP, DAP, critérios do laboratório e contabilidade de processos |

## Usar a CLI

Na instalação Debian, use `ade`. Para trabalhar com os binários locais, rode os comandos abaixo na raiz desta entrega. O exemplo cria uma área de dados de teste e abre apenas o projeto de exemplo embutido.

```sh
export ADE_HOME="$(mktemp -d)"
ADE="$PWD/artifacts/ade"
"$ADE" bootstrap
"$ADE" sample
```

O comando `sample` devolve o identificador do workspace e as raízes absolutas. O índice da primeira raiz é zero. Para consultar os arquivos, copie o valor de `id` e substitua `ID_DO_WORKSPACE`.

```sh
"$ADE" list '{"workspace":"ID_DO_WORKSPACE","root":0,"path":""}'
"$ADE" read '{"workspace":"ID_DO_WORKSPACE","path":"src/orbita.mjs"}'
"$ADE" search '{"workspace":"ID_DO_WORKSPACE","query":"periodoOrbital"}'
"$ADE" runs '{"workspace":"ID_DO_WORKSPACE","limit":20}'
```

O primeiro argumento é a ação. O segundo aceita um objeto JSON ou `-` para ler o JSON por stdin. Sem segundo argumento, a CLI usa `{}`. Em chamadas avulsas, `start` e `replay` esperam o término e imprimem `run` e `result`. `flowStart` espera o fluxo. Use a janela ou `ade serve` para tarefas interativas. Uma chamada avulsa que detectar uma autorização pendente cancela a execução. Para voltar ao diretório de dados padrão no mesmo terminal, use `unset ADE_HOME`.

### Comandos e eventos com uma conexão persistente

Execute `ade serve` e mantenha stdin aberto durante as tarefas. Cada linha representa um objeto JSON. Escolha um `id` distinto para cada pedido, correlacione as respostas e espere a resposta de uma ação antes de enviar outra que dependa dela. O servidor permite pedidos concorrentes.

```json
{"id":1,"method":"open","params":{"roots":["/projetos/api","/projetos/cliente"],"name":"Loja"}}
```

A resposta usa `{"id":1,"result":...}` ou `{"id":1,"error":"..."}`. As notificações usam `{"event":"run","data":...}`. Em Tauri, a interface invoca `dispatch` com `{action,payload}` e escuta `ade:run`, `ade:event`, `ade:flow`, `ade:file`, `ade:pty`, `ade:ptyExit`, `ade:diagnostics`, `ade:dap` e `ade:protocolExit`.

A CLI envia cada notificação de atividade com o ID da execução, o tipo e o número de sequência. Na janela, o Tauri agrupa os avisos `ade:event` por execução em intervalos de 65 ms. O núcleo grava cada evento no SQLite antes de emitir o aviso. Para ler o histórico completo, use `events` com o último número de sequência lido em `after`. O cliente Python [driver.py](../tests/driver.py) implementa o protocolo.

| Objetivo | Ações e campos principais |
| --- | --- |
| Abrir e persistir | `bootstrap`, `open {roots,name}`, `workspace {workspace}`, `trust {workspace,trusted}`, `saveState {workspace,key,data}` |
| Editar | `list`, `read`, `write`, `rename`, `mkdir` com `workspace,root,path`. Para substituir o texto em `write`, envie `content` e o `hash` lido |
| Pesquisar | `search {workspace,query,names,regex,sensitive,limit}`, `index {workspace,enabled}`, `skills`, `watch` |
| Configurar | `validateConfig` e `saveConfig` recebem `workspace,config`. A versão do esquema é 1 |
| Preparar e iniciar | `compose` e `start` recebem a mesma tarefa. Confira `blocked`, `capabilities`, `documents` e `tools` antes de executar |
| Conversas | `sessions {workspace,scope,query,offset,limit}` e `sessionEdit {workspace,id,patch}` |
| Observar | `runs {workspace,session,offset,limit}`, `run {id}`, `details {id}`, `runLineage {workspace,id}` e `events {id,after,before,limit}` |
| Intervir | `cancel {id}`, `redirect {id,text}` e `approve {id,allow}`. Para `approve`, use o ID da permissão contido em `data.id` do evento persistido |
| Conferir e aplicar | `verify {id,command}`, `checks {id,offset}` da mais recente para a mais antiga, `changes {id}`, `diff {id,path}`, `comment`, `review`, `apply` e `combine {workspace,ids,command}` |
| Fluxos | `validateFlow {spec}`, `flowPreview {workspace,spec}`, `flowStart {workspace,spec}`, `flowState {workspace,id}`, `flowTransferPreview {workspace,id,step}`, `flowApprove {workspace,id,step,approval,allow,token?}`, `flowReconcile {workspace,id}`, `flowResume {workspace,id,decisions}`, `flowCancel {workspace,id}`, `flowList` |
| Diagnóstico | `resources`, `reconcile {id}`, `replay {id}`, `pending`, `shutdown` |

Exemplo de entrada de `compose` ou `start` após importar a configuração do Órbita e autorizar o projeto.

```json
{
  "workspace": "ID_DO_WORKSPACE",
  "root": 0,
  "agent": "limites",
  "profile": "contrato",
  "environment": "local",
  "mode": "isolated",
  "prompt": "Teste uma altitude negativa"
}
```

[O teste do Órbita](../tests/orbita.py) mostra a sequência completa. A autorização da verificação está vinculada à solicitação pendente do processo que executa a tarefa. Responda na mesma instância.

## Do pedido à revisão

1. O núcleo valida a raiz, a confiança e a política. Ele combina os documentos do perfil, agente e tarefa, elimina duplicatas, registra os hashes e inclui os resultados selecionados. As capacidades podem ser conhecidas, ausentes ou ainda desconhecidas. O adaptador ACP negocia recursos ao iniciar.
2. A execução recebe ID, sessão, número de tentativa e registro no SQLite. A concorrência padrão é três, ajustável entre um e dezesseis. O escalonamento coordena as instâncias que compartilham o mesmo diretório de dados.
3. `read` usa uma cópia de leitura e retira as ferramentas gerenciadas de alteração. `isolated` usa uma worktree destacada quando a raiz é Git com base disponível, ou uma cópia em outros casos. `direct` exige autorização explícita e atua no checkout selecionado. Evite `direct` para experimentar código.
4. Uma proposta isolada conserva a base, a lista de mudanças e o conteúdo para comparar. `diff` retorna a versão e os trechos. Envie a `review` os campos `id,path,version,hunks`. Se houver edições abertas, inclua `buffer,bufferHash`. Ao resolver um conflito manualmente, envie `resolution` e gere uma nova prévia.
5. `apply` recebe a seleção exata e o `token` da prévia. O núcleo recalcula a versão do disco e o resultado. Alterações entre revisão e aplicação exigem uma nova confirmação. Com `bufferOnly`, o editor recebe o texto mesclado e o usuário decide quando salvá-lo.
6. Em um workspace com várias raízes, `combine` monta cópias para a integração, com diretórios como `root-0` e `root-1`. Os testes integrados locais usam o diretório comum e registram o resultado. A combinação não altera os checkouts originais. Veja [o fluxo API e cliente](../tests/contract.py).

![Revisão de base, estado atual e proposta](images/apply.png)

A confirmação de commit local inclui HEAD, árvore preparada e mensagem. A operação usa comandos Git com hooks desabilitados, cria o commit e verifica a referência ao atualizá-la. Confira as mudanças preparadas antes de aprovar. O aplicativo não faz push automático.

## Conversas

Uma conversa agrupa tentativas com o mesmo `session` no workspace. Uma continuação com o mesmo runtime conserva esse identificador. Ao trocar o runtime, a nova sessão referencia a tentativa anterior em `previous`. A busca também localiza uma tentativa antiga pelo pedido ou resumo. A lista dá preferência a solicitações de autorização e conversas fixadas.

```sh
"$ADE" sessions '{"workspace":"ID_DO_WORKSPACE","scope":"inbox","query":"órbita","limit":30}'
"$ADE" sessionEdit '{"workspace":"ID_DO_WORKSPACE","id":"ID_DA_TENTATIVA","patch":{"title":"Órbita","pinned":true}}'
"$ADE" runs '{"workspace":"ID_DO_WORKSPACE","session":"ID_DA_CONVERSA","limit":12}'
```

`sessions` devolve `count` e uma página de `sessions`. Cada item contém a tentativa representativa em `run`, a quantidade total em `total`, o título, a marca de atividade e os indicadores de fixação e arquivamento. Os filtros são `inbox`, `active`, `waiting`, `failed`, `pinned` e `archived`. Use `offset` para avançar a página.

`sessionEdit` recebe o ID de **uma tentativa**. Cada campo do patch é opcional. O título admite uma linha de até 100 caracteres. O texto vazio restaura o pedido original. `pinned` altera a fixação e `archived` altera o arquivamento. Uma conversa com trabalho em curso permanece acessível. Iniciar outra tentativa na mesma sessão a restaura. Arquivar preserva os arquivos e os dados locais. As regras de retenção continuam valendo.

## Retomada e repetição

- **Retomar** usa o identificador nativo quando o runtime confirmou suporte e a sessão é compatível.
- **Transferir** permite definir `handoff` para a tentativa em `previous` e as entradas em `inputs`. O padrão `full` inclui objetivo, decisões, referências, resposta, patch e verificações. `answer` envia a resposta. `resultAndChecks` acrescenta as verificações. O modo reduzido é incompatível com `resume: true`. Revise a prévia, os documentos, o perfil e as ferramentas do próximo agente. Respostas e saídas de testes podem conter dados sensíveis.
- **Reproduzir** usa entradas congeladas e reconstrói a base original em outra cópia. Exige que o ambiente, a política e os adaptadores necessários continuem compatíveis. Uma reprodução solicita novas aprovações. O binário externo, o serviço e o modelo ainda podem variar.
- **Recuperar** usa travas de propriedade. Após uma interrupção, a ADE marca tentativas abandonadas e fluxos incompletos. `reconcile` apresenta PIDs conhecidos, referências Git, arquivos e operações observadas. Ações externas podem ter consequências fora desse registro. Confira os efeitos antes de repetir uma tarefa.

### Fluxos

Use **Fluxos → JSON** para editar uma especificação v1, v2 ou v3. Use **Ver plano** para conferir os executores e os bloqueios antes de iniciar. Consulte o [contrato compartilhado e o desenho dos checkpoints](fluxos.md). O formulário valida identificadores, ciclos, dependências e limites. As etapas sem dependências podem começar em paralelo. Cada etapa usa `success`, `failure` ou `always`. O fluxo aceita até 64 etapas e limite de um dia. O campo `attempts` admite de 1 a 8 requisições em caso de HTTP 429 no Runtime ADE, com orçamento explícito e custo verificável. Falhas de etapa exigem revisão antes de uma nova tentativa. O fluxo aceita leitura ou cópia isolada. Em fluxos v3, selecione itens por etapa de origem e revise a transferência antes do envio. Fluxos v1 e v2 continuam usando `task.handoff`.

No v3, configure **Verificação obrigatória da entrega** em uma etapa de leitura com uma dependência Local e isolada na mesma raiz. Na CLI, adicione à etapa `"verification": {"source": "pedreiro", "command": "node --test"}`. Confirme o comando na tentativa de verificação. O comando e o agente usam uma cópia temporária dos arquivos da entrega, sem diretório Git. A versão combina o hash da base e dos arquivos materializados, com as permissões no Unix. O fluxo exige confiança, autorização de comandos e política que permita acesso à entrega.

Em **Revisar entrega**, inspecione o comando, o resultado, os logs e a tentativa que verificou o diff. Na CLI, `deliveryStatus {id}` consulta o estado usando o ID da entrega e `checks {id}` consulta a evidência da tentativa de verificação. A aplicação exige verificação bem-sucedida da versão atual, checkout compatível e revisão de todas as alterações do arquivo de texto. Corrija as falhas na etapa de origem e reexecute a verificação. A revisão da versão anterior expira após a reexecução.

Para repetir uma etapa, passe a `flowStart` o `id` do fluxo anterior, `step` e a especificação atual. O núcleo compara as entradas, o código e os resultados das dependências para decidir o que reaproveitar.

![Reexecução de uma etapa e reaproveitamento de outra](images/graph-reuse.png)


### Preview web em revisão

Após uma tentativa em **cópia isolada** no ambiente **Local**, abra **Revisão → Preview web**. Selecione uma pasta da cópia que contenha `index.html`, como `dist`. A ADE serve arquivos estáticos pelo endereço `127.0.0.1` em uma porta livre. Use o botão para abrir o navegador padrão e recarregue a página ali. Se a porta escolhida estiver ocupada, troque-a ou deixe o campo em branco. Para trocar de pasta ou porta, feche o preview e inicie outro.

Em **Capturar uma página**, informe um caminho local e selecione a captura de tela, um elemento por seletor CSS ou os erros e avisos do console durante o carregamento. Cada captura abre a página em um perfil temporário do Chrome/Chromium. A ADE restringe as requisições da página à origem do preview. A captura requer Node.js e Chrome/Chromium no sistema. Para indicar outro executável, configure `ADE_PREVIEW_CHROMIUM` com seu caminho absoluto. [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/)

Escolha o resultado da navegação e registre sua observação. A ADE guarda URL, pasta, raiz, tentativa, commit-base, horário, resultado HTTP e referência da captura no histórico de verificações junto ao diff. Em **Ver evidência capturada**, selecione os itens e prepare uma nova tarefa. A prévia do contexto mostra o destino e os dados escolhidos antes de autorizar o envio. Elemento e console são texto. A captura de tela exige o Runtime ADE com um modelo que aceite imagens. Fechar o preview ou a ADE libera a porta. A retenção remove a captura com os demais artefatos da tentativa.

Na sessão `ade serve`, inicie com `webPreviewStart {workspace,id,folder,port?}` e consulte a URL com `webPreviewOpen {workspace,id,previewId}`. Para capturar, use `webPreviewCapture {workspace,id,previewId,options:{path,selector,screenshot,consoleErrors}}`. Use o ID retornado em `webPreviewVerify {workspace,id,previewId,capture?,outcome,observation}` e consulte o conteúdo por `webEvidence {workspace,id,capture}`. Para anexar em uma nova tarefa, envie `webEvidence:{run,capture,items}` em `compose`, com itens entre `screenshot`, `element` e `console`. Revise a composição e passe o `webReview` retornado como `webApproval` em `start` com a mesma tarefa. Encerre o servidor com `webPreviewStop {workspace,id,previewId}`.

O preview serve builds estáticos locais. A extensão para ambientes remotos depende de um encaminhamento de porta confirmado pela ADE e vinculado ao ambiente e à tentativa. Uma futura captura remota deve manter as mesmas regras de escopo, revisão e retenção.

### Avaliação de projetos pela CLI

Use `ade eval-suite -` para comparar respostas da aplicação com casos do Laboratório. O check recebe critérios obrigatórios e diagnósticos, e registra o commit do projeto e o resultado no relatório em JSON. O modo local avalia as respostas fornecidas pelo projeto. [Formato da suíte, importação, exportação e exemplo de CI](../examples/avaliacao/README.md).

## Dados e limites

Consulte [backup e restauração](backup.md) para copiar os dados locais ou recuperar um histórico em outro diretório.

A CLI informa o caminho de dados em `bootstrap.home`. No Linux o padrão usual é `~/.local/share/ade-desktop`. `ADE_HOME` escolhe outro diretório. Mantenha-o fora do projeto que será analisado. O banco `ade.sqlite3` guarda metadados e estado. A pasta `runs/<id>/` guarda os artefatos disponíveis, incluindo `input.json`, `base.json`, `result.md` e `checks.json`. O layout conserva caminhos de abas locais. Salve os buffers para preservar o texto ao encerrar.

**Conteúdo sensível.** Arquivos, prompts, respostas, diffs, logs, testes, comentários e exemplos do laboratório podem conter dados privados em texto claro. Chaves do Runtime ADE são armazenadas no cofre do sistema, vinculadas à referência e à URL do provedor. CLIs externos controlam a própria autenticação e podem ler o ambiente do usuário. Evite incluir segredos em prompts, argumentos ou arquivos de configuração. Leia o conteúdo revisável antes de exportar em `ade.run/1` ou criar um caso de regressão.

**Retenção.** A janela padrão é 30 dias. O valor zero indica retenção ilimitada. A limpeza é explícita em Configurações. `purge` lista os IDs elegíveis e só remove com `confirm:true`, sem tarefas ativas no workspace. Guarde alterações importantes antes de retirar uma área de trabalho. A limpeza do histórico não apaga cópias exportadas nem os casos do laboratório.

**Limites de trabalho.** Até 32 raízes por workspace. Editor de texto UTF-8 com até 4 MiB por arquivo. Índice opcional de até 250 mil nomes, em memória. A criação de uma base limita cada arquivo a 64 MiB, o conjunto a 1 GiB e a contagem a 100 mil arquivos. Links simbólicos e arquivos administrativos de Git são excluídos das operações de arquivo da ADE. Builds podem precisar de dependências ignoradas pelo Git. Prepare-as na cópia ou use uma imagem adequada. A composição admite até 64 documentos, 1 MiB na etapa dos documentos e 2 MiB no contexto final.

**Fronteiras de acesso.** O acesso aos arquivos pela API é limitado à raiz. A worktree protege a revisão das mudanças e compartilha os metadados Git. Executáveis de terceiros, terminais, depuradores e verificações são código com o acesso do processo que os inicia. Use projetos confiáveis. Para tarefas com exigência de isolamento ou sem rede, selecione Docker e ative as políticas correspondentes. Verifique o que a imagem fornece e os volumes montados. O Runtime ADE executa o cliente de inferência no host e é bloqueado quando essas garantias de processo são obrigatórias.
