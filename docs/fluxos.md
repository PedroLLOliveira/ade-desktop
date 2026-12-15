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

Use **Fluxos → Ver capacidades** ou envie `{"workspace":"ID_DO_WORKSPACE","spec":{...}}` para `ade flowPreview -` por stdin. Envie o mesmo JSON para `ade flowStart -` para executar. A prévia consulta as etapas sem iniciar processos de agentes. Resultados futuros das dependências entram na composição quando a etapa fica pronta. No início da v2, cada etapa registra as capacidades e os requisitos, o agente, runtime, modelo solicitado, perfil, raiz, ambiente, política e referências ao provedor e à credencial. Antes de cada despacho, o núcleo recompõe a tarefa, valida requisitos e confere o hash da configuração efetiva. Uma alteração exige revisar e iniciar outra execução. A tentativa conserva a entrada efetivamente usada em `input.json`. O cofre fornece a credencial ao runtime no momento do uso. A ADE não grava o valor do cofre como parte do fluxo.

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

Em **Fluxos**, aguarde **Revisar transferência**. A prévia exibe o destino efetivo, os dados que seguem no prompt, redações, truncamentos e itens indisponíveis. A redação automática cobre padrões comuns de informações sensíveis. Revise o texto antes de aprovar. A ADE exige outra revisão se a configuração ou a seleção materializada mudar. Para provedores gerenciados pelo próprio executor, a ADE mostra o runtime e a configuração que controla, e a conta e o endpoint internos dependem desse executor.

Pela CLI, use `ade serve` e mantenha o processo aberto durante a revisão. Envie um objeto JSONL por comando, com `id`, `method` e `params`.

1. Chame `flowStart` com `workspace` e `spec`.
2. Quando `flowState` ou um evento `flow` mostrar a etapa em `approval`, chame `flowTransferPreview` com `workspace`, o `id` do fluxo e `step`.
3. Confira a prévia e envie `flowApprove` com os mesmos parâmetros, `allow: true` e o `token` da prévia. Para recusar, envie `allow: false`.
4. Consulte `runLineage` com `workspace` e o `id` da tentativa. O registro de transferência guarda IDs, referências e hashes do conteúdo enviado. Em **Execuções**, **Origem e transferências** reúne esses dados e os vínculos para outras tentativas, inclusive conversas arquivadas. Se a retenção remover a origem, o registro identifica os itens indisponíveis enquanto a tentativa receptora estiver preservada.

Fluxos v1 e v2 continuam usando `task.handoff`. Para migrar para v3, substitua `task.inputs`, `task.previous`, `task.resume` e eventuais modos explícitos de `task.handoff` pela seleção em `transfer`. Para revisar o envio novamente, reexecute a etapa em **Fluxos**.

## Desenho dos checkpoints para a #40

A ADE mantém o motor compartilhado em Rust. Os checkpoints do LangGraph e suas pausas para intervenção humana servem de referência para o desenho. A implementação usa o grafo e o estado local da ADE. [Persistência no LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence), [Interrupções no LangGraph](https://docs.langchain.com/oss/python/langgraph/interrupts)

### Identidade e transições

A identidade da execução é o ID do fluxo dentro do workspace. Dentro dela, a etapa usa o ID da especificação e cada tentativa recebe um ID de execução próprio e um ordinal crescente. As mudanças de estado confirmadas são persistidas antes de emitirem eventos à janela ou à CLI. Ao retomar, a interface recarrega o estado persistido, inclusive quando a emissão do evento falhou.

| Momento             | Estado e registro durável propostos                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preparar despacho   | Em uma transação, fixar identidade da tentativa, configuração, hash de entradas, dependências, reserva e identificador estável da operação. Registrar a intenção antes de liberar o trabalho para o executor.                                             |
| Aguardar aprovação  | Persistir a solicitação com escopo e hash do conteúdo exibido. Associar a decisão à solicitação, ao workspace, à etapa e à tentativa. Consumir a autorização uma vez e somente para o hash registrado.                                                    |
| Confirmar conclusão | Gravar artefatos em arquivos temporários, sincronizar e publicar sob nomes imutáveis. Persistir juntos o estado terminal, as referências e hashes verificados, o resultado da operação, o uso e a liberação da reserva. Só então desbloquear dependentes. |
| Confirmar falha     | Persistir causa, evidências e estado dos efeitos. Tornar disponível a repetição apenas quando a classificação permitir e os efeitos tiverem sido reconciliados.                                                                                           |
| Cancelar            | Persistir o pedido antes de sinalizar filhos locais e o executor. Parar despachos dependentes. Persistir o desfecho confirmado ou a parada remota sem confirmação. Manter efeitos sem confirmação disponíveis para revisão.                               |

A janela e a CLI usam a trava de propriedade por fluxo no mesmo diretório de estado. A retomada adquire a trava antes de ler e reconciliar o estado, revalida o estado no banco e mantém a trava até terminar ou entregar a propriedade. A alteração do estado da etapa e o novo número da tentativa ocorrem sob a mesma transação. A aprovação feita de outra instância usa a revisão persistida da solicitação. Se a revisão ou o hash mudou, a decisão é recusada e a interface recarrega a solicitação.

### Retomada e reconciliação

O motor atual usa o estado do fluxo no SQLite e arquivos por execução. Ele marca execuções abandonadas, preserva ramos terminados e compara entradas na repetição seletiva. Para a #40, o último checkpoint confirmado passa a ser a fonte de retomada. O motor procura também tentativas e operações ligadas ao fluxo despachadas no intervalo entre dois checkpoints. Um ramo concluído continua válido quando sua configuração, raiz, base, entradas e artefatos requeridos correspondem ao registro. Uma dependência ausente ou com hash divergente bloqueia o consumo e invalida os resultados que dependeriam dela. Irmãos independentes permanecem disponíveis.

Operações locais repetíveis podem voltar à fila a partir das entradas confirmadas. Para um efeito externo, a intenção persistida carrega o mesmo identificador em todas as consultas de reconciliação e em eventual repetição idempotente suportada pelo executor. A reconciliação registra o efeito confirmado, a confirmação de que não ocorreu ou o estado incerto. Quando o destino não oferece confirmação, exponha as evidências e exija decisão humana antes de iniciar outra operação. Para aplicação de alterações, revalide a base, a política e o hash do diff exibido. Uma mudança de artefato, entradas, destino ou política invalida a aprovação correspondente.

### Compatibilidade e homologação

A evolução do armazenamento segue a política de migração e restauração da #11. Preserve os IDs e os registros antigos e acrescente os checkpoints com migração versionada. A leitura de entradas antigas preserva o significado da v1. Tentativas antigas sem intenção, hash ou confirmação suficientes continuam visíveis no histórico e exigem reconciliação manual antes de repetir um possível efeito. O backup deve incluir o SQLite e os artefatos referenciados, com verificação de integridade ao restaurar.

Na #40, exercite a matriz abaixo com dois processos, o mesmo diretório de estado temporário e um executor controlado que registre o número de efeitos por identificador. Na #45, repita a recuperação e a troca autorizada de executor no cenário multiprovedor.

| Falha injetada                                                     | Resultado esperado                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Queda depois de gravar a intenção e antes do despacho              | Uma tentativa pode sair da fila após retomar, sob a mesma identidade da operação.                             |
| Queda após despacho ou perda de conexão após efeito simulado       | Consultar o destino pelo identificador. Confirmar uma ocorrência ou manter o estado incerto e exigir decisão. |
| Queda após publicar artefatos e antes de gravar a conclusão        | Verificar hashes antes de associar artefatos ao checkpoint. Consumidores aguardam a confirmação.              |
| Janela e CLI retomam simultaneamente                               | Uma instância detém a propriedade. Há um único despacho para a tentativa.                                     |
| Aprovação pendente após reinício ou após troca de artefato         | Reapresentar a solicitação persistida. A revisão antiga deixa de autorizar conteúdo alterado.                 |
| Falta um artefato ou o destino perde a confirmação de cancelamento | Impedir consumo de artefato inválido, preservar irmãos válidos e expor o efeito incerto.                      |
