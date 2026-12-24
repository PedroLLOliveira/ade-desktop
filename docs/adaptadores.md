# Conectar ferramentas, ambientes e agentes

Comece em **Configurações** para provedores, ambientes e adaptadores. Em **Agentes e perfis**, escolha o runtime, o papel, as instruções, os documentos e as permissões. O botão **JSON** permite editar o mesmo item do formulário. Salve para que a alteração valha para as próximas execuções. Em uma nova tarefa, escolha o perfil separadamente.

## Uma configuração para começar

O [arquivo do Órbita](../examples/orbita/.ade/config.json) é um exemplo executável sem serviço externo. Para trabalhar com um modelo seu, edite estes valores no **Workspace → Arquivo versionável** ou use os formulários correspondentes. Substitua `modelo-instalado` pelo ID de um modelo servido localmente. A importação substitui a configuração ativa do workspace após confirmação. Preserve sua versão atual se quiser retomá-la.

```json
{
  "version": 1,
  "agents": [
    {
      "id": "leitor",
      "name": "Leitor de contratos",
      "role": "Revisor de interfaces",
      "runtime": "builtin",
      "provider": "local",
      "model": "modelo-instalado",
      "prompt": "Cite arquivos e identifique hipóteses que ainda precisam de teste.",
      "tools": ["read", "search"],
      "timeout": 300,
      "turns": 6,
      "maxTokens": 2048
    }
  ],
  "profiles": [
    {
      "id": "equipe",
      "name": "Contrato da equipe",
      "instructions": "Confira a compatibilidade com clientes existentes.",
      "sources": [{"root": 0, "path": "docs/contrato.md"}],
      "required": ["files"]
    }
  ],
  "providers": [
    {
      "id": "local",
      "name": "Modelo local",
      "url": "http://127.0.0.1:11434/v1",
      "models": ["modelo-instalado"]
    }
  ]
}
```

Com o perfil **Contrato da equipe**, o arquivo `docs/contrato.md` deve existir na primeira raiz. Omitir `environments` preserva os valores padrão de uma nova configuração, com os ambientes Local e Container. Caso forneça a lista, inclua `{"id":"local","name":"Local","kind":"local","network":true}`. IDs devem ser únicos dentro da respectiva coleção.

### Documentos e skills

O seletor **Localizar skills** procura arquivos `SKILL.md` nas raízes. Selecione fontes pontuais para anexar. A prévia mostra o texto e sua versão. Um repositório de regras pode ser uma raiz adicional e servir vários perfis. Escolha o índice correto em `root`. Um diretório de regras também pode fornecer documentos selecionados.

### Harness do projeto

Ao abrir uma raiz com um harness reconhecido, a ADE oferece **Revisar configuração**. A prévia mostra a origem, as instruções usadas, os perfis e as rotas. Escolha um ambiente e um runtime já configurados e aplique. O perfil da raiz fica disponível na nova tarefa. Cada rota ou skill importada ganha um modelo de fluxo com uma etapa editável e o contexto selecionado.

O importador reconhece o contrato Stack Docs v1 em `.agents/project.yaml`, com a biblioteca em `.agents/shared` ou em um diretório de submódulo declarado em `stack_docs.path`. Ele resolve a herança dos perfis, carrega os recursos obrigatórios de cada rota e mantém a precedência das instruções locais. No formato genérico, reconhece `AGENTS.md` e instruções de Claude, Gemini e Copilot, instruções locais declaradas em `opencode.json`, regras Cursor declaradas como globais e arquivos `SKILL.md` nas pastas de skills locais. A importação usa instruções em texto e segue a confiança e as permissões já configuradas na ADE.

Reabra a revisão quando a origem mudar. A ADE mostra a origem, a impressão digital do conteúdo importado e os documentos adicionados, alterados ou removidos. Em um workspace confiável, a prévia também registra o commit Git da origem, quando disponível. Arquivos com mudanças locais são identificados pela impressão do conteúdo lido.

A atualização guarda a configuração anterior da raiz, incluindo perfis, fluxos, ambiente e runtime. Use **Restaurar revisão anterior** para alternar entre as duas configurações aplicadas. A ADE conserva edições manuais e avisa se algum ID estiver em conflito ou se o ambiente ou o runtime original estiver indisponível. A restauração atua sobre a configuração da ADE e pode ser usada mesmo com a origem indisponível. **Remover importação** retira os perfis e fluxos ainda gerenciados pelo harness e limpa seu histórico nessa raiz.

## Runtimes e provedores

| Escolha | Integração implementada | O que preparar |
| --- | --- | --- |
| Claude Code | `claude -p` em `stream-json` com canal de controle: pedidos de permissão e `AskUserQuestion` aparecem na conversa. Ferramentas selecionadas, custo e sessão quando informados | Executável `claude` e autenticação do CLI no ambiente escolhido |
| Codex | `codex app-server` (JSON-RPC): aprovações de comando, de arquivos e de permissões, perguntas e confirmações de conectores, inclusive autorização por URL, aparecem na conversa. Modo de acesso por tarefa, mensagens e uso reportado | Executável `codex` configurado no destino |
| OpenCode | Sessões pelo protocolo ACP, eventos, modelos e permissões negociados | Executável `opencode` com suporte a [ACP](https://opencode.ai/docs/cli/acp/) |
| Runtime ADE | Chat Completions por HTTP, streaming SSE ou resposta JSON, ferramentas, delegação e redirecionamento | URL base, ID do modelo, credencial quando necessária e capacidades do servidor |
| Adaptador ACP | Processo com JSON-RPC, comunicação de sessões e cancelamento | Adaptador da categoria `acp` com `command` definido |
| CLI genérica | Prompt em stdin até EOF, linhas de stdout como mensagens, código de saída | Adaptador `cli`. A ADE observa o processo e os arquivos resultantes |
| Provedor por processo | Pedido `complete` e resposta JSONL do SDK v1 | Adaptador `provider`. Veja [o SDK](../examples/sdk/README.md) |

No Runtime ADE, informe a URL base sem `/chat/completions`. A ADE acrescenta essa parte ao enviar o pedido e não segue redirecionamentos HTTP. Use HTTPS fora de localhost. Para usar uma chave, configure um identificador em `credential`, salve o provedor e depois grave a chave pelo campo de credencial. Se o cofre estiver indisponível, a chamada com credencial falha.

Os preços de entrada e saída são informados em dólares por milhão de tokens. Um custo ausente aparece como desconhecido. Se a execução tiver um orçamento, o Runtime ADE exige ambos os preços, verifica a estimativa antes de cada turno e interrompe a execução quando o uso necessário ao cálculo não é informado. Um orçamento é uma proteção operacional e o faturamento efetivo continua sob controle do provedor.

**Ver contexto** lista as capacidades e as restrições que bloqueiam a tarefa. Para ACP, parte delas permanece desconhecida até a [inicialização do protocolo](https://agentclientprotocol.com/protocol/v1/initialization). A ADE confirma os requisitos pendentes antes de enviar o prompt. Há diferenças entre uma sessão filha criada pela ADE e um subagente interno do runtime. A visibilidade dos internos depende dos eventos recebidos, como os [eventos opcionais do ACP](https://agentclientprotocol.com/protocol/v1/subagents).

## Pedidos que dependem de você

Quando o agente precisa de uma decisão, a execução fica em **Aguardando autorização** e a conversa mostra um cartão por tipo de pedido: aprovação (comando, arquivos, permissões), pergunta com opções ou texto, confirmação de conector (formulário) e autorização externa (link e espera). Nada é aprovado automaticamente. A ADE registra cada pedido (`permission`) e seu desfecho (`decision`: permitido, recusado, respondido, expirou ou cancelado) no histórico da execução. O valor de respostas em texto segue ao agente, mas não é gravado no registro.

Um pedido sem resposta expira após **Espera por resposta** (`interactionTimeout`, 300 s por padrão, definido por agente) e conta como recusa. O agente recebe o motivo. Mantenha esse prazo menor que o **Tempo** da execução, que continua contando durante a espera.

| Runtime | Aprovação | Pergunta | Conector e autorização |
| --- | --- | --- | --- |
| Codex | Sim | Sim | Sim |
| Claude Code | Sim | Sim (`AskUserQuestion`, inclusive múltipla escolha) | Não há conectores MCP neste modo |
| OpenCode e ACP | Sim (`allow_once` ou `reject_once`) | Não existe no ACP v1 | Não existe no ACP v1 |
| Runtime ADE | Sim (comando, escrita, ferramenta MCP, delegação) | Não | Elicitações MCP recebem erro explícito do cliente |

**Permitir nesta sessão** aparece quando o provedor sabe lembrar a decisão: no Codex, quando o pedido lista `acceptForSession` (ou ao pedir permissões adicionais); no Claude, quando ele sugere uma regra de permissão, aplicada só à sessão e nunca gravada nas configurações. Decisões permanentes (como uma regra de execução do Codex) não são oferecidas.

Requisições nativas sem suporte são respondidas com erro e aparecem como **Pedido do agente não atendido**, nunca ficam sem resposta.

## Conferir uma CLI autenticada

Use a CLI da ADE instalada e autorize a conta e a cota do runtime antes do teste.
O roteiro cria um workspace temporário com um prompt sintético em modo
**Somente leitura** e mantém o resultado resumido em JSON. Execute uma vez por
runtime e selecione `codex`, `claude` ou `opencode` conforme o executor disponível.

```sh
python3 tests/authenticated_cli.py --ade /usr/bin/ade --runtime codex --allow-authenticated
```

Adicione `--resume` para autorizar um segundo turno que usa a sessão anterior.
O relatório registra as versões, os tipos de evento, a retomada (se solicitada)
e a disponibilidade de tokens e custo. Confira o relatório antes de compartilhá-lo.
Se o runtime não oferecer retomada nativa, confira a transferência revisável com
o mesmo prompt sintético pela janela. Use os fixtures da matriz para reproduzir
cancelamento e erros de limite sem uma conta. [Validação local](validacao.md)

Em 16 de dezembro de 2026, a ADE 0.5.0 instalada no Linux completou a tarefa
sintética com o Codex CLI 0.177.4 autenticado. A tentativa retornou o código
esperado, registrou a sessão, emitiu eventos de processo e resposta e informou
tokens. O custo ficou desconhecido. A prova usou um turno. A [matriz do DEB v0.6.0-rc.1](homologacao-nativa.md#clis-autenticadas--9)
documenta a transferência e o cancelamento do Codex, a retomada nativa
do Claude e a cobertura local de OpenCode.

## Homologar um Runtime ADE autohospedado

A matriz de compatibilidade pode ser executada sem uma conta externa com [llama.cpp](https://github.com/ggml-org/llama.cpp) e [Qwen2.5-1.5B-Instruct-GGUF](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF). Use a mesma revisão do modelo nos dois endpoints. No exemplo, o arquivo é `qwen2.5-1.5b-instruct-q4_k_m.gguf` e o identificador exposto é `qwen-test`.

Crie a CA e a chave descartável em um diretório local da homologação. O certificado HTTPS precisa incluir `127.0.0.1` ou `localhost` como nome alternativo, conforme a URL usada. Use a chave descartável para autenticar no serviço HTTPS. Mantenha a chave privada e o arquivo da credencial fora do repositório.

Em dois terminais, inicie o mesmo modelo por HTTP e HTTPS de loopback.

```sh
llama-server -m qwen2.5-1.5b-instruct-q4_k_m.gguf --alias qwen-test --host 127.0.0.1 --port 18080 -c 4096 --temp 0
llama-server -m qwen2.5-1.5b-instruct-q4_k_m.gguf --alias qwen-test --host 127.0.0.1 --port 18443 -c 4096 --temp 0 \
  --ssl-cert-file servidor.pem --ssl-key-file servidor.key --api-key-file chave-teste
```

Aponte `ADE_PROVIDER_CA_FILE` para o PEM da CA se o servidor usar uma CA privada. Essa variável adiciona a CA às raízes confiáveis do Runtime ADE para o processo. A validação do certificado e do nome do host continua ativa. Use a CA apenas no perfil de teste.

```sh
ADE_PROVIDER_CA_FILE=/caminho/ca.pem ADE_BIN=/caminho/ade python3 -u tests/runtime_compatibility.py \
  --http http://127.0.0.1:18080/v1 --https https://127.0.0.1:18443/v1 --model qwen-test \
  --key-file /caminho/chave-teste --report .local/validation/runtime.json
```

O roteiro verifica prévia, streaming, leitura por ferramenta, resposta truncada, cancelamento durante streaming, autenticação e detecção de regressão pelo avaliador de trecho. O cofre do sistema precisa estar acessível durante a execução. O relatório registra a presença da contagem de tokens e mantém o custo desconhecido quando a tabela de preços está ausente.

Para repetir a comparação no **Laboratório de IA**, crie um caso cujo resultado esperado seja `ORBIT-4821` e selecione os agentes dos dois endpoints. Compare um prompt que peça `ORBIT-4821` com outro que peça `WRONG-4821`. Abra os detalhes da regressão e confira a tentativa anterior e o motivo da avaliação. Para testar 429 ou uso ausente, use uma configuração de teste que reproduza essas respostas. O [teste controlado do Runtime ADE](../tests/models.py) cobre HTTP 429, orçamento, resposta sem contagem de tokens e cancelamento.

## MCP e delegação

Exemplo de adaptador stdio para o servidor usado nos testes, com caminho a ajustar.

```json
{
  "id": "amostra",
  "name": "Ferramenta local",
  "kind": "mcp",
  "command": ["node", "/caminho/ade-desktop/tests/fixtures/mcp.mjs"]
}
```

Registre a integração, habilite os comandos na política do workspace confiável e escolha `mcp:amostra` nas ferramentas do agente do Runtime ADE. Use uma cópia isolada. Confira cada solicitação antes de autorizar. O cliente negocia a sessão, lista ferramentas e encaminha as chamadas em stdio. [Contrato de ferramentas MCP](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

Para delegar, inclua `delegate` em `tools` e os IDs permitidos em `delegates`. A ADE pede confirmação, mostra o destinatário e limita as permissões da sessão filha às do pai e do workspace. A profundidade de delegação é limitada a três níveis. Use as etapas de um fluxo se a sequência e os responsáveis já forem conhecidos.

## Servidores de linguagem e depuração

Estes dois objetos podem ser cadastrados separadamente em **Configurações → Adaptadores**. Use o caminho absoluto do binário se ele não estiver no PATH do aplicativo.

```json
[
  {
    "id": "ts",
    "name": "TypeScript",
    "kind": "lsp",
    "extensions": ["ts", "tsx", "js", "jsx"],
    "command": ["typescript-language-server", "--stdio"]
  },
  {
    "id": "gdb",
    "name": "GDB",
    "kind": "dap",
    "command": ["gdb", "-nx", "--quiet", "-i=dap"],
    "options": {"stopAtBeginningOfMainSubprogram": true}
  }
]
```

Abra um arquivo correspondente para sincronizar o texto com o servidor. Use **Ctrl Shift O** para símbolos e **F12** para definição. Em **Depuração**, abra o código-fonte salvo, selecione um adaptador DAP e preencha o caminho relativo do programa já compilado. Indique as linhas dos pontos de parada separadas por vírgula. O painel aceita pausa, continuação, avanço, entrada, saída e inspeção da pilha. [Teste reproduzível com TypeScript, GCC e GDB](../tests/protocols.py).

## Ambientes

Cada objeto representa um item da coleção `environments`. Os caminhos e identificadores abaixo são exemplos.

```json
[
  {"id":"local","name":"Local","kind":"local","network":true},
  {"id":"node","name":"Node sem rede","kind":"docker","image":"node:22-bookworm-slim","network":false},
  {"id":"dev","name":"Dev Container","kind":"devcontainer","path":"/workspaces/projeto","helper":["ade"]},
  {"id":"laboratorio","name":"Servidor SSH","kind":"ssh","target":"minha-maquina","path":"/srv/projeto","helper":["/opt/ade/bin/ade"]},
  {"id":"ubuntu","name":"Ubuntu WSL","kind":"wsl","target":"Ubuntu","path":"/home/dev/projeto","helper":["ade"]}
]
```

- **Docker** monta a cópia da tarefa em `/workspace`. A imagem deve existir localmente e conter as ferramentas usadas. A imagem Node inicial permite executar JavaScript. Para executar um CLI de IA dentro do contêiner, prepare uma imagem com o executável e um método apropriado de autenticação. O contêiner usa `--pull=never`, sistema-base somente leitura e rede desativada por padrão.
- **SSH** usa o cliente local com `BatchMode=yes`. Configure a autenticação e confira a chave do host fora da ADE. O diretório remoto deve ser absoluto. A montagem de um terminal interativo solicita PTY.
- **WSL** usa `wsl.exe`, o nome da distribuição e o caminho Linux. Instale o auxiliar Linux dentro da distribuição.
- **Dev Container** usa `devcontainer exec --workspace-folder` com a raiz local que identifica o ambiente em execução. Prepare e inicie o contêiner previamente. Instale o auxiliar e as ferramentas necessárias dentro dele.
- **Extensão** permite implementar um transporte por processo. [Exemplo de ambiente do SDK](../examples/sdk/environment.mjs).

### Arquivos em outro ambiente

Para SSH, WSL, Dev Container e extensões, disponibilize a CLI `ade` compatível com o sistema de destino. Defina o campo `helper` se ela estiver fora do PATH. Escolha o ambiente pela barra inferior, abra o explorador e conecte-se ao destino. Os arquivos remotos ficam em abas próprias. Enquanto houver abas abertas, a ADE consulta seus hashes periodicamente. Ao reiniciar, a conexão precisa ser aberta novamente.

No destino, `ade helper` recebe um objeto por stdin e responde com `version`, `id` e `result` ou `error`. A pasta corrente é a raiz da operação. Por exemplo, em uma pasta de teste com a CLI no PATH, execute

```sh
echo '{"version":1,"id":"1","method":"hello","params":{}}' | ade helper
```

Os métodos são `hello`, `list`, `read`, `write`, `mkdir`, `search`, `watch` e `state`. No núcleo, chame `remote` com `op:"hello"` e repasse a chave `key` devolvida como `remoteKey` nas operações seguintes. Mudanças na configuração do destino invalidam essa chave. A operação `watch` aceita até 64 caminhos por chamada.

Se a conexão cair, a aba remota mantém as edições em memória. Use **Reconectar ambiente** para consultar novamente o destino. Após reconectar, a aba mostra o ambiente e o caminho completo do arquivo. Se o arquivo também mudou no destino, salvar abre a comparação antes de gravar. Ao reabrir o projeto, a ADE recupera as referências das abas remotas. Salve as edições antes de fechar o projeto. Quando a saída de uma verificação for interrompida, confira os efeitos no destino antes de iniciar outra verificação. A ADE registra o resultado disponível e não repete o comando automaticamente.

As tarefas nesses destinos usam o modo **Checkout atual**, com confirmação e comparação do estado remoto antes e depois. Prefira um checkout remoto dedicado. Documentos de perfis vêm das raízes locais. Para anexar um documento remoto a uma tarefa, abra o arquivo em **Arquivos do ambiente** e selecione a aba correspondente em **Anexar**. A ADE lê a versão salva pelo auxiliar e mostra ambiente, caminho e SHA-256 em **Ver contexto**. Dois arquivos com o mesmo caminho relativo aparecem separados pela origem. A ADE relê os documentos ao iniciar a tarefa e registra o conteúdo efetivamente usado. Uma chave de destino desatualizada exige reabrir o arquivo. As etapas de fluxo e configurações versionáveis continuam usando anexos locais.

A ADE bloqueia **Cópia isolada** antes de executar nesses ambientes. Para editar com revisão e aplicação seletiva, use uma cópia local ou Docker. Para editar diretamente no ambiente remoto, a ADE confere o hash na hora de gravar. Se houver conflito, revise a mesclagem e salve novamente. Cancelar a comparação preserva os arquivos salvos. O Runtime ADE atua em arquivos locais ou na montagem Docker.

## Diagnosticar MCP sem um modelo

Em **Configurações → Adaptadores → Inspecionar MCP**, consulte o servidor stdio, confira os catálogos e valide uma chamada antes de usar o adaptador em um agente. Veja o [roteiro do inspetor MCP](inspetor-mcp.md) para permissões, confirmação por chamada, exportação revisada e limites.
