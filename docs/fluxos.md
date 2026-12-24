# Contrato de fluxos e execução durável

## Especificação compartilhada

A janela e a CLI usam a mesma especificação JSON e o mesmo motor em Rust. A versão 1 continua disponível para abrir, validar e repetir fluxos existentes. A versão 2 acrescenta `requiredTools` e a validação e o registro da configuração efetiva antes do início. Ao migrar um fluxo, mude `version` para `2` e confira a prévia. O validador aponta a versão incompatível ou o campo inválido.

```json
{
  "id": "planejamento",
  "name": "Planejamento",
  "version": 2,
  "timeout": 120,
  "steps": [
    {
      "id": "plano",
      "name": "Propor plano",
      "after": [],
      "condition": "success",
      "approval": false,
      "attempts": 1,
      "requiredTools": ["read"],
      "task": {
        "agent": "engenheiro",
        "root": 0,
        "environment": "local",
        "profile": "projeto",
        "mode": "read",
        "prompt": "Leia os requisitos e proponha um plano com critérios de aceite.",
        "required": ["attachments"]
      }
    }
  ]
}
```

O exemplo pressupõe um agente `engenheiro` com leitura habilitada e um perfil `projeto` cadastrados. `task.runtime`, `task.provider` e `task.model` pedem uma seleção explícita. Ao trocar o runtime do agente, a ADE descarta o modelo e o provedor herdados e aplica as opções da tarefa. O Runtime ADE permite escolher o endpoint por referência de provedor. CLIs externos usam o provedor que configuraram. Quando a escolha do modelo é explícita, a etapa exige suporte a essa escolha.

As entradas usam `task.sources` para documentos, `task.inputs` para IDs de tentativas e `after` para resultados das etapas anteriores conforme `task.handoff`. O agente fornece instruções de formato de saída em `output`. O perfil pode definir comandos de verificação. A execução registra resposta, verificações e alterações da cópia isolada. Formato solicitado em texto e saída validada contra um esquema são capacidades distintas. A capacidade `structuredOutput` informa indisponibilidade nesta versão.

Use **Fluxos → Ver plano** ou envie `{"workspace":"ID_DO_WORKSPACE","spec":{...}}` para `ade flowPreview -` por stdin. Envie o mesmo JSON para `ade flowStart -` para executar. A prévia consulta as etapas sem iniciar processos de agentes. Resultados futuros das dependências entram na composição quando a etapa fica pronta. No início da v2, cada etapa registra as capacidades e os requisitos, o agente, runtime, modelo solicitado, perfil, raiz, ambiente, política e referências ao provedor e à credencial. Antes de cada despacho, o núcleo recompõe a tarefa, valida requisitos e confere o hash da configuração efetiva. Uma alteração exige revisar e iniciar outra execução. A tentativa conserva a entrada efetivamente usada em `input.json`. O cofre fornece a credencial ao runtime no momento do uso. A ADE não grava o valor do cofre como parte do fluxo.

A prévia mostra `true` para disponível, `false` para indisponível e `null` para desconhecida. `task.required` e os requisitos do perfil exigem suporte confirmado. Na v2, bloqueios conhecidos impedem o início do fluxo, inclusive em etapas condicionais. Em ACP, a confirmação de `resume` e `model` é adiada até a negociação. Se a escolha ou a retomada solicitada falhar, o agente não recebe o prompt. A tentativa registra capacidades negociadas em `negotiated.json`. [Inicialização do ACP](https://agentclientprotocol.com/protocol/v1/initialization)

| Capacidade              | Runtime ADE                                                 | ACP                                               | CLI genérico                                          |
| ----------------------- | ----------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| Retomada nativa         | Indisponível                                                | Confirma na inicialização                         | Indisponível                                          |
| Cancelamento            | Solicitação ao runtime                                      | Solicitação à sessão e encerramento local         | Encerramento local do processo                        |
| Eventos e uso           | Eventos e uso quando o endpoint informa                     | Eventos do protocolo; uso desconhecido na prévia  | Mensagens de texto e eventos locais; uso indisponível |
| Documentos de texto     | Incluídos no contexto                                       | Incluídos no prompt                               | Incluídos na entrada padrão                           |
| Ferramentas e interação | Ferramentas permitidas pela política e pedidos de aprovação | Pedidos de permissão via protocolo                | Sem ferramentas gerenciadas ou interação pela ADE     |
| Subagentes              | Delegação gerenciada pela ADE quando configurada            | Visibilidade depende do anúncio de sessões filhas | Visibilidade indisponível                             |

O cancelamento indica que a ADE consegue solicitar a parada. A confirmação de efeitos no destino depende da integração. Claude e Codex têm integração própria de eventos, uso reportado e escolha de modelo. Claude oferece retomada nativa no ambiente compatível. Eventos opcionais podem deixar métricas ou subagentes internos sem registro. `delegation` indica delegação gerenciada pela ADE. `subagents` também representa a visibilidade de filhos expostos por executores externos. [Subagentes no ACP](https://agentclientprotocol.com/protocol/v1/subagents)

`requiredTools` usa os IDs de ferramentas gerenciadas pela ADE, como `read`, `search`, `write` e `command`. A disponibilidade considera o modo da tarefa, o executor e a política do workspace. Para `mcp:<id>`, a prévia confirma a integração habilitada. A conexão e a descoberta das ferramentas ocorrem na execução, antes da inferência. A disponibilidade de uma ferramenta continua sujeita a permissões durante o uso.


## Canteiro de Obras no Órbita

Abra o exemplo **Órbita** e importe `.ade/config.json` em **Configurações → Workspace → Arquivo versionável**. Na tela **Fluxos**, acione **Clonar Canteiro de Obras** pelo teclado ou pelo mouse. O modelo usa três executores locais em Node.js quando a configuração Órbita está ativa. Em outros projetos, a mesma ação cria as três etapas com Claude como runtime inicial.

1. Em **Ver plano**, confira dependências, transferências, cópias isoladas e aprovações. Edite os papéis no formulário e salve o fluxo.
2. Execute. Revise o plano enviado ao Pedreiro. Quando a tentativa pedir a verificação do perfil, confira o comando `node --test` e confirme. Revise o patch e as verificações selecionados para o Servente.
3. Use **Revisar entrega** na etapa do Pedreiro. Confira o diff e o resultado dos testes antes de aplicar. Se houver mais de uma entrega, **Integrar entregas** abre a revisão das cópias selecionadas e apresenta os conflitos.
4. Use **Exportar JSON** e **Importar JSON** para transportar a mesma especificação que a CLI aceita. Após uma falha, edite o papel e use **Reexecutar etapa**. O histórico mostra quais etapas foram reaproveitadas. Ao reabrir a ADE, volte à tela Fluxos para ver o fluxo e a tentativa selecionados.

A especificação distribuída está em `.ade/flows/canteiro.json` no Órbita. Na CLI, use o JSON no campo `spec` de `flowStart` em `ade serve`, com o ID do workspace que recebeu a configuração do exemplo. Use `flowTransferPreview` e `flowApprove` nas transferências, e `approve` para a verificação solicitada pelo Pedreiro. O teste reproduzível em Linux roda com `python3 tests/canteiro_window.py --cli-only` após compilar a CLI.

## Orquestração automática

Em **Fluxos → Orquestrar tarefa**, configure o agente coordenador, as rotas e os agentes executores que o projeto permite. Configure o modelo e, quando necessário, o provedor do coordenador em **Agentes e perfis**. A coordenação aceita Runtime ADE, adaptadores de provedor ou Claude Code com `ANTHROPIC_API_KEY`. Os executores podem usar runtimes diferentes na mesma rota. As rotas vêm dos fluxos salvos, incluindo modelos importados do harness. Use fluxos v3 e cópias isoladas para etapas de edição.

1. Informe o objetivo e clique em **Propor plano**. O coordenador recebe o objetivo, as orientações e o catálogo de rotas e agentes. Ele roda sem ferramentas da ADE e em uma pasta de trabalho vazia. Pode pedir esclarecimento quando faltar informação.
2. Confira a rota, o agente e o modelo por etapa. Em **Contexto e ferramentas**, revise a pasta do projeto, os dados que cada agente receberá e as permissões efetivas. A seleção usa a configuração do agente escolhido. A pasta, o ambiente, as verificações e as dependências vêm da rota.
3. **Aprovar e executar** abre o acompanhamento do fluxo. Alterações na configuração ou no contexto invalidam a prévia. As transferências e a revisão do diff seguem as aprovações da ADE. O último planejamento fica disponível ao fechar e reabrir o painel.

Na CLI, use `orchestrationGet` para consultar o catálogo e `orchestrationSave` com `settings` contendo `coordinator`, `routes`, `workers` e, opcionalmente, `guidance`. Envie o `objective` em `orchestrationPlan`. Consulte o `id` retornado com `orchestrationPreview` e envie o `token` revisado junto do mesmo `id` para `orchestrationStart`. Todos os comandos recebem `workspace`.

## Transferências revisáveis na v3

Fluxos novos na janela usam a v3. O campo `after` mantém as dependências e, por padrão, nenhuma saída passa de uma etapa para outra. Para compartilhar, configure `transfer` na etapa **de destino**, usando os IDs em `after` como chaves. Em uma etapa que depende de `plano` e `investigacao`, por exemplo:

```json
{
  "after": ["plano", "investigacao"],
  "transfer": {
    "plano": ["objective", "acceptance", "decisions", "documents"],
    "investigacao": ["base", "answer", "patch", "checks"]
  }
}
```

`acceptance` é uma lista de critérios da etapa de origem. `documents` materializa as cópias anexadas naquela tentativa, com caminho e versão. `checks` inclui as saídas das verificações registradas. Os itens são encaminhados como dados e sujeitos às autorizações normais do executor. O núcleo compara as bases registradas das origens e verifica a base de destino ao transferir um patch. As origens e referências selecionadas devem pertencer à mesma raiz do workspace. A opção **Bloquear transferências de contexto em fluxos revisáveis**, em **Configurações → Política dos agentes**, recusa o envio.

Em **Fluxos**, aguarde **Revisar transferência**. A prévia exibe o destino efetivo, os dados que seguem no prompt, redações, truncamentos e itens indisponíveis. A redação automática cobre padrões comuns de informações sensíveis. Revise o texto antes de aprovar. A ADE exige outra revisão se a configuração, a revisão do checkout ou a seleção materializada mudar. A retomada invalida aprovações pendentes e verifica os artefatos antes de reaproveitar um checkpoint. Para provedores gerenciados pelo próprio executor, a ADE mostra o runtime e a configuração que controla, e a conta e o endpoint internos dependem desse executor.

Pela CLI, use `ade serve` e mantenha o processo aberto durante a revisão. Envie um objeto JSONL por comando, com `id`, `method` e `params`.

1. Chame `flowStart` com `workspace` e `spec`.
2. Quando `flowState` ou um evento `flow` mostrar a etapa em `approval`, chame `flowTransferPreview` com `workspace`, o `id` do fluxo e `step`.
3. Confira a prévia e envie `flowApprove` com os mesmos parâmetros, `approval` (o `approvalId` da etapa), `allow: true` e o `token` da prévia. Para recusar, envie `approval` e `allow: false`.
4. Consulte `runLineage` com `workspace` e o `id` da tentativa. O registro de transferência guarda IDs, referências e hashes do conteúdo enviado. Em **Execuções**, **Origem e transferências** reúne esses dados e os vínculos para outras tentativas, inclusive conversas arquivadas. Se a retenção remover a origem, o registro identifica os itens indisponíveis enquanto a tentativa receptora estiver preservada.

Fluxos v1 e v2 continuam usando `task.handoff`. Para migrar para v3, substitua `task.inputs`, `task.previous`, `task.resume` e eventuais modos explícitos de `task.handoff` pela seleção em `transfer`. Para revisar o envio novamente, reexecute a etapa em **Fluxos**.

## Desenho dos checkpoints para a #40
## Checkpoints e recuperação

A ADE mantém o motor compartilhado em Rust. Os checkpoints do LangGraph e suas pausas para intervenção humana servem de referência para o desenho. A implementação usa o grafo e o estado local da ADE. [Persistência no LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence), [Interrupções no LangGraph](https://docs.langchain.com/oss/python/langgraph/interrupts)

### Identidade e transições

A identidade da execução é o ID do fluxo dentro do workspace. Dentro dela, a etapa usa o ID da especificação e cada tentativa recebe um ID de execução próprio e um ordinal crescente. As mudanças de estado confirmadas são persistidas antes de emitirem eventos à janela ou à CLI. Ao retomar, a interface recarrega o estado persistido, inclusive quando a emissão do evento falhou.

| Momento             | Estado e registro durável                                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preparar despacho   | Persistir a identidade da tentativa, o hash das entradas e a reserva no estado do fluxo antes de criar a execução. O mesmo ID identifica a operação nos eventos e em `ADE_OPERATION_ID` para processos que a ADE inicia. A execução registra o despacho antes de chamar o runtime. |
| Aguardar aprovação  | Persistir o ID da tentativa proposta, o hash do contexto e as entradas revisáveis. Conferir o ID recebido e gravar a decisão sob a trava compartilhada. Recalcular o hash antes do despacho. Mudança de conteúdo, entradas, política ou destino exige outra decisão.               |
| Confirmar conclusão | Gravar e sincronizar os artefatos. Confirmar no registro da tentativa o estado terminal, o uso e o hash que cobre os artefatos. O fluxo só libera a reserva e desbloqueia dependentes depois de confirmar esse registro e conferir o conteúdo.                                     |
| Confirmar falha     | Persistir causa, evidências e estado dos efeitos. Se o processo encerrou sem confirmar o resultado, manter a etapa como efeito incerto. Resultados explícitos do processo continuam sujeitos à política de repetição configurada.                                                  |
| Cancelar            | Persistir o pedido antes de sinalizar filhos locais e o executor. Parar despachos dependentes. Aguardar o encerramento dos filhos gerenciados pela ADE e registrar quando um destino remoto não confirmou o estado final. Manter efeitos incertos para revisão.                    |

A janela e a CLI usam a trava de propriedade por fluxo no mesmo diretório de estado. A retomada adquire a trava antes de ler e reconciliar o estado, revalida o estado no banco e mantém a trava até terminar ou entregar a propriedade. A atualização do estado da etapa e do número da tentativa usa a mesma gravação no SQLite. Outra instância pode aprovar uma etapa do fluxo apresentando o ID da tentativa proposta. Pedidos interativos do runtime, como delegação e permissões de ferramentas, pertencem à instância que iniciou a tentativa. Se a revisão ou o hash mudou, a decisão é recusada e a interface recarrega a solicitação.

### Retomada e reconciliação

O motor atual usa o estado do fluxo no SQLite e arquivos por execução. Ele marca execuções abandonadas, preserva ramos terminados e compara entradas na repetição seletiva. O último checkpoint confirmado orienta a retomada com o mesmo ID de fluxo. O motor procura também tentativas e operações ligadas ao fluxo despachadas no intervalo entre dois checkpoints. Um ramo concluído continua válido quando sua configuração, raiz, base, entradas e artefatos requeridos correspondem ao registro. Uma dependência ausente ou com hash divergente bloqueia o consumo e invalida os resultados que dependeriam dela. Irmãos independentes permanecem disponíveis.

Uma tentativa interrompida antes do despacho volta à fila com um novo ID. Se o runtime já podia ter produzido um efeito, a ADE lista a tentativa anterior, processos, descendentes e operações observadas. O usuário verifica o destino e confirma a repetição com o token das evidências exibidas. O token expira quando as evidências mudam. Processos ainda ativos ou gasto desconhecido num fluxo com orçamento bloqueiam a repetição. Uma confirmação autoriza outra tentativa e não desfaz efeitos anteriores. Para aplicação de alterações, revalide a base, a política e o hash do diff exibido. Uma mudança de artefato, entradas, destino ou política invalida a aprovação correspondente.

### Janela e CLI

Use **Retomar fluxo** na tela Fluxos. A janela recupera ramos válidos, reapresenta aprovações e abre a revisão se uma tentativa ficou com efeito incerto. **Cancelar** grava um pedido que a instância proprietária lê mesmo quando veio de outra janela.

Na CLI, `ade flowReconcile -`, `ade flowResume -` e `ade flowCancel -` recebem `{"workspace":"ID_DO_WORKSPACE","id":"ID_DO_FLUXO"}` por stdin. Quando houver efeitos incertos, inclua em `flowResume` um objeto `decisions` com o ID de cada etapa e o token retornado por `flowReconcile`. Use a janela ou `ade serve` se a retomada exigir interação. A etapa usa `flowApprove` com `step`, `approval` (o `approvalId` do estado atual) e `allow`. A retomada conserva o gasto registrado e abre um novo intervalo com o limite de tempo da especificação.

### Compatibilidade e homologação

Os checkpoints acrescentam campos opcionais aos registros JSON no SQLite. IDs e histórico anteriores continuam legíveis. Uma tentativa antiga sem hash continua no histórico e requer reexecução da etapa de origem para servir de checkpoint. A política de backup e restauração da #11 deve abranger o SQLite e os artefatos referenciados.

Os testes Rust injetam falhas nos registros do SQLite. No Linux, `tests/flow_windows.py` usa duas janelas Tauri e a CLI no mesmo diretório temporário com um provedor local controlado. A validação multiprovedor com executores autenticados está na #45.

| Falha injetada                                                     | Resultado esperado                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Queda depois de gravar a intenção e antes do despacho              | Uma tentativa pode sair da fila após retomar, sob a mesma identidade da operação.                             |
| Queda após despacho ou perda de conexão após efeito simulado       | Consultar o destino pelo identificador. Confirmar uma ocorrência ou manter o estado incerto e exigir decisão. |
| Queda após publicar artefatos e antes de gravar a conclusão        | Verificar hashes antes de associar artefatos ao checkpoint. Consumidores aguardam a confirmação.              |
| Janela e CLI retomam simultaneamente                               | Uma instância detém a propriedade. Há um único despacho para a tentativa.                                     |
| Aprovação pendente após reinício ou após troca de artefato         | Reapresentar a solicitação persistida. A revisão antiga deixa de autorizar conteúdo alterado.                 |
| Falta um artefato ou o destino perde a confirmação de cancelamento | Impedir consumo de artefato inválido, preservar irmãos válidos e expor o efeito incerto.                      |

## Limites de execução

`maxConcurrentSteps` limita as etapas despachadas em cada fluxo e a fila continua sujeita às permissões e à concorrência do workspace. `maxDelegationDepth` aceita de 0 a 3 e é transmitido aos filhos. O campo `timeout` de uma etapa usa o menor valor entre os limites da etapa, do agente e do fluxo. Os campos novos são opcionais e podem ser ajustados na janela ou no JSON enviado pela CLI.

As duas variantes de `flowPreview` mostram `limits` para cada etapa. O prazo efetivo é `timeout`, o teto individual é `maxCost`, a capacidade máxima simultânea é `concurrentSteps`, a profundidade da delegação é `delegationDepth` e a quantidade de reenvios elegíveis é `rateLimitRetries`. Dependências, aprovações, reservas e outros trabalhos no mesmo workspace podem restringir ainda mais a concorrência. As prévias de fluxo salvo e de JSON avulso fazem as mesmas verificações de custo. Se o fluxo define um teto e qualquer agente não tiver um limite compatível, o início falha antes da primeira chamada.

O cancelamento de uma etapa interrompe as delegações que ela mantém. Se o prazo da etapa vence durante uma delegação, a tentativa pai registra o tempo excedido e a tentativa filha é cancelada. O histórico conserva o vínculo entre as duas tentativas.

Uma etapa com teto financeiro que ainda oferece delegação é bloqueada na composição. A ADE exige que cada etapa tenha seu próprio limite antes de reservar uma parcela do orçamento compartilhado. Uma tentativa despachada com uso ausente ou incompleto mantém a parte da reserva que ainda não foi contabilizada e suspende os próximos despachos do fluxo com orçamento. O histórico mostra separadamente gasto informado e reserva.

A cada turno do Runtime ADE, o histórico separa a estimativa antes do envio (`turn.estimatedMaxCost`), o uso devolvido pelo provedor (`usage`) e a reserva que continua comprometida. O cálculo prévio usa o tamanho em bytes do pedido, a saída máxima em tokens e os preços configurados por milhão. Essa estimativa não garante o valor da fatura externa. A confirmação depende das métricas que o provedor devolve. Uma tarifa desatualizada, um modelo multimodal ou regras de cobrança específicas podem alterar o custo real. O limite do Claude Code é repassado a `--max-budget-usd`. Um executor sem suporte verificável a teto não pode usar uma etapa com teto. Chamadas externas, autenticação e cobrança permanecem sob controle do executor.

No runtime ADE, uma resposta HTTP 429 pode repetir a mesma requisição de modelo, com espera exponencial, no máximo `attempts - 1` vezes por tentativa de execução. A espera considera `Retry-After` em segundos. Outros formatos de cabeçalho deixam o erro visível sem repetir. A espera permanece sujeita ao tempo e cancelamento do agente. Erros de transporte seguem o caminho de reconciliação, e a repetição não escolhe outro provedor nem executa novamente as ferramentas anteriores.

O evento `providerFailure` diferencia falha de rede, limite do provedor, recusa de credenciais, erro de requisição e resposta inconclusiva. Registra a categoria e o status HTTP quando disponível. A ADE descarta o corpo de erro do provedor, que pode repetir partes da requisição. Se a cobrança continuar desconhecida, a tentativa fica com a reserva pendente mesmo quando a causa da falha é conhecida. A troca de provedor exige revisar o fluxo, o destino e a seleção de dados antes de executar novamente.

O [teste com duas instâncias](../tests/flow_budget.py) interrompe o controlador durante uma requisição, confere a reserva em outra instância e reabre a ADE para testar o bloqueio da repetição. Também mede os intervalos dos reenvios e simula cabeçalho incorreto, cota esgotada, credencial recusada e perda de conexão, tudo em loopback.

Falhas permanentes não repetem a etapa inteira, mesmo com custo informado e `attempts > 1`. Esse campo limita as requisições elegíveis a repetição por HTTP 429 no Runtime ADE. Uma nova tentativa de etapa depende de revisão pela janela ou por `flowResume`/`flowStart`. Falhas de transporte ou cancelamentos após despacho podem ter efeitos incertos; o motor exige reconciliação antes de repetir.

## Gatilhos locais por CLI e CI

A primeira entrega da #54 recebe eventos explicitamente pela CLI ou por `ade serve`. O gatilho guarda uma cópia da especificação v2/v3, a época de confiança e as configurações efetivas dos executores no workspace. A ativação valida ferramentas, políticas e orçamento como na prévia de um fluxo manual. Mudanças no agente, perfil, provedor, destino, política ou confiança exigem revisar e salvar o gatilho novamente. O cofre continua fornecendo credenciais em execução.

Revise a especificação versionada, por exemplo `.ade/flows/ci.json`, com `flowPreview`. Para ativar sua cópia local, substitua o ID do workspace e execute:

```sh
export ADE_WORKSPACE='ID_DO_WORKSPACE'
python3 - "$ADE_WORKSPACE" .ade/flows/ci.json <<'PY' | ade flowTriggerSave -
import json, sys
from pathlib import Path
print(json.dumps({"workspace": sys.argv[1], "trigger": {
    "id": "ci", "source": "ci:projeto", "spec": json.loads(Path(sys.argv[2]).read_text())
}}))
PY
```

O arquivo de fluxo segue o mesmo contrato de **Exportar JSON**. A ativação é uma ação explícita local; editar o arquivo depois não modifica o gatilho ativo. Para registrar outra versão, revise a nova prévia e repita a ativação.

Um job de CI no mesmo host e diretório `ADE_HOME` pode enviar um evento estável:

```sh
python3 - "$ADE_WORKSPACE" "$GITHUB_RUN_ID" <<'PY' | ade flowTrigger -
import json, sys
print(json.dumps({"workspace": sys.argv[1], "id": "ci", "event": "github-run:" + sys.argv[2]}))
PY
```

O mesmo workspace, gatilho e evento sempre apontam para o mesmo fluxo persistido. Reentregas retornam `duplicate: true`; não consomem outra tentativa, orçamento ou aprovação. Uma reentrega de fluxo ativo pela CLI retorna seu estado imediatamente, sem cancelá-lo. A CLI aguarda a conclusão de um evento novo e retorna erro se o fluxo não concluir com sucesso. Quando uma etapa pede interação, o comando encerra o fluxo como no `flowStart`; use a janela ou `ade serve` para aprovar. Uma reentrega de resultado terminal conserva o resultado, inclusive falhas.

Cada gatilho aceita um fluxo por vez. Um evento diferente recebido durante execução, aprovação ou reconciliação pendente é recusado antes do despacho e pode ser reenviado depois. Não há fila de eventos nem tentativas de entrega em segundo plano. Se o host estiver desligado ou o processo não iniciar, o emissor conserva o evento e o reenvia. Depois de uma queda, uma reentrega apenas consulta o estado reconciliado: a retomada exige `flowReconcile`/`flowResume`. Atualizar ou reativar o gatilho não apaga identidades de eventos anteriores. A deduplicação depende da preservação do SQLite em `ADE_HOME`; runners efêmeros precisam conservar o estado pelo mecanismo de backup da ADE.

O registro `trigger` de `flowState` conserva origem, evento, horário do recebimento, hash da especificação normalizada, commit Git de cada raiz (ou `null`) e fingerprints dos executores. Os nós conservam políticas, limites e destino efetivos. O gatilho executa a cópia atual do projeto; não faz checkout do commit do evento. As bases efetivamente usadas ficam nas tentativas. Na tela **Fluxos → Gatilhos**, consulte origem, especificação registrada e estado habilitado/revogado, mesmo antes do primeiro evento. Reabra a lista para atualizar alterações feitas pela CLI ou por outra janela. **Revogar gatilho** impede novos eventos e preserva o histórico; uma execução em andamento precisa ser cancelada separadamente. Habilitado não garante despacho: mudanças de confiança ou configuração continuam exigindo revisão e novo `flowTriggerSave`. A origem de cada evento também pode ser consultada na execução. Na CLI:

```json
{"id":1,"method":"flowTriggerList","params":{"workspace":"ID_DO_WORKSPACE"}}
{"id":2,"method":"flowTriggerRevoke","params":{"workspace":"ID_DO_WORKSPACE","id":"ci"}}
{"id":3,"method":"flowCancel","params":{"workspace":"ID_DO_WORKSPACE","id":"ID_DO_FLUXO"}}
```

Envie as linhas por `ade serve`. Revogar impede eventos novos; a execução em andamento tem cancelamento separado. Reentregas continuam consultando resultados existentes. O histórico de eventos permanece no estado do workspace e deve ser incluído no planejamento de privacidade e backup; evite segredos nos identificadores e na origem.

### Agenda local delegada ao sistema

A ADE não mantém um agendador próprio nesta fase. No Linux, um timer de usuário do systemd pode chamar a CLI com uma identidade por data local. Em um script local `disparar-ci.py`, configure caminhos absolutos e o workspace:

```python
import json, os, subprocess
from datetime import datetime
from zoneinfo import ZoneInfo

event = "daily:" + datetime.now(ZoneInfo("America/Sao_Paulo")).date().isoformat()
subprocess.run(["/caminho/ade", "flowTrigger", "-"], text=True, check=True,
    env={**os.environ, "ADE_HOME": "/caminho/estado"},
    input=json.dumps({"workspace": "ID_DO_WORKSPACE", "id": "ci", "event": event}))
```

Em `~/.config/systemd/user/ade-ci.service`, configure:

```ini
[Unit]
Description=Fluxo local da ADE
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /caminho/disparar-ci.py
```

Em `~/.config/systemd/user/ade-ci.timer`:

```ini
[Unit]
Description=Agenda diária da ADE
[Timer]
OnCalendar=*-*-* 09:00:00 America/Sao_Paulo
Persistent=true
[Install]
WantedBy=timers.target
```

Confira a próxima ocorrência com `systemd-analyze calendar '*-*-* 09:00:00 America/Sao_Paulo'` antes de ativar o timer com `systemctl --user enable --now ade-ci.timer`. O fuso explícito acompanha as regras da base de fusos do sistema. `Persistent=true` dispara uma vez ao voltar de uma indisponibilidade, sem reproduzir todos os dias perdidos; o script usa a data local do disparo. Repetições nessa data são deduplicadas. Se o fluxo anterior ainda precisar de revisão, o serviço falha e o operador pode repetir o mesmo evento após resolver a pendência. Desative com `systemctl --user disable --now ade-ci.timer` e revogue o gatilho para bloquear chamadas diretas. Windows e macOS podem usar seus agendadores nativos com o mesmo contrato da CLI, sem homologação desses agendadores nesta entrega.

`tests/flow_triggers.py` simula um evento de CI/agenda, reentrega por CLI, queda do controlador, reinício, reconciliação e despacho único após aprovação. `tests/models.py` verifica o orçamento, uso ausente, HTTP 429 e timeout pelos caminhos manual e de gatilho usando apenas um provedor local. Os testes Rust cobrem disputa entre instâncias, revogação, mudança de confiança e política e cancelamento sem despacho das dependências.

Eventos remotos autenticados e webhooks ficam para uma fase que defina autenticação do emissor, autorização por repositório/commit, proteção contra replay, limites de entrada e persistência da entrega. O campo `source` é metadado local e não autentica serviços remotos.

## Regressões de qualidade e operação

A suíte de regressão compara um agente único e um fluxo revisável na mesma base sintética. Os cenários mostram como uma transferência incompleta afeta o teste da entrega e quais tentativas são reaproveitadas após uma falha. [Medir regressões em fluxos](regressoes-fluxos.md)

## Navegação do Servente na entrega web

Na etapa de leitura que verifica a entrega isolada do Pedreiro, habilite **Verificar no navegador**. Configure o comando do projeto (testes e/ou build), a pasta pública com `index.html`, a página inicial e as ações. A CLI usa o mesmo campo opcional `verification.browser` nos fluxos v3:

```json
{
  "verification": {
    "source": "pedreiro",
    "command": "node --test",
    "browser": {
      "folder": "dist",
      "path": "/",
      "steps": [
        { "action": "fill", "selector": "#nome", "value": "Ada" },
        { "action": "click", "selector": "#saudar" },
        { "action": "assertText", "selector": "#resultado", "value": "Olá Ada" }
      ],
      "screenshot": false
    }
  }
}
```

O comando roda primeiro na cópia materializada da versão da entrega. Se passar, a ADE abre o mesmo servidor estático de **Preview web** nessa cópia, em porta automática de `127.0.0.1`, e executa o roteiro com Chrome/Chromium headless. Node.js e o navegador precisam estar disponíveis no ambiente Local; `ADE_PREVIEW_CHROMIUM` pode apontar para o executável absoluto. A prévia bloqueia o início se essas ferramentas estiverem ausentes. A autorização de **Executar verificação da entrega** apresenta comando, roteiro e versão. Confiança, permissão de comandos, acesso à entrega e políticas de rede continuam obrigatórios.

O roteiro aceita de 1 a 20 ações `click`, `fill` (input ou textarea) e `assertText` (contém o texto), incluindo pelo menos uma conferência com texto não vazio. Cada conferência espera até 3 segundos; o processo completo do navegador tem limite de 20 segundos e também respeita cancelamento e prazo da etapa. Requisições fora da origem do preview são bloqueadas. Essa primeira entrega cobre aplicações estáticas locais; servidores de desenvolvimento, autenticação, abas adicionais e ferramentas de navegador externas ainda não participam deste contrato.

Em **Revisar entrega**, abra a verificação obrigatória para conferir URL, horário, versão do navegador, console, falha e captura opcional. Os dados ficam no histórico local da tentativa verificadora, cobertos pelo hash da evidência e vinculados à tentativa e versão do Pedreiro. Console e mensagens recebem a redação usual; imagens e valores preenchidos podem conter dados privados. Revise antes de compartilhar. Esses dados não são enviados automaticamente a outro provedor.

Falha no comando, na navegação, na conferência, timeout ou cancelamento bloqueia a aprovação da entrega. O preview e a árvore local de processos são encerrados ao sair da verificação. Reexecute o Pedreiro após uma correção e repita as etapas dependentes: a aprovação e as evidências da versão anterior deixam de autorizar a nova entrega. Para usar Playwright ou outro verificador do projeto, mantenha o comando de verificação existente; o roteiro embutido é opcional.

A regressão local `ADE_BIN=/caminho/ade python3 tests/browser_delivery.py` demonstra preenchimento, clique, falha funcional, correção, evidências, timeout, cancelamento, recusa de evidência adulterada e aplicação humana da versão verificada, sem contas nem cota externa. O cenário complementa o Canteiro de Obras (#57) e a navegação do Servente (#59); a homologação com modelos autenticados do épico permanece separada.
