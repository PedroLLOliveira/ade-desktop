# Investigar uma falha externa no Laboratório

Recurso da `main` posterior à pré-release `v0.6.0-rc.1`. A leitura usa um arquivo local. O exemplo não precisa de conta, coletor ou rede externa.

1. Abra **Laboratório de IA → Importar trace → Escolher arquivo** e selecione [o exemplo de duas operações](../tests/fixtures/trace-otlp.json).
2. A ADE seleciona o primeiro erro. A ferramenta `buscar_planeta` levou 23,5 ms e atingiu o tempo limite. Siga **Origem** para conferir a chamada do modelo `atlas`, com 25 tokens de entrada e zero de saída. Use **Apenas erros** para voltar à falha.
3. Escolha **Revisar caso**. Mantenha apenas `Qual é o quarto planeta?` em **Entrada** e escreva `Marte` em **Esperado**. O esperado começa vazio em operações com erro. Nas demais, a saída observada é só uma sugestão. Dê um nome ao caso e salve.
4. Escolha um executor de teste, escreva `Responda · {{entrada}}` e use **Avaliar conjunto**. Confira a resposta, o critério de comparação e a execução no histórico. Essa avaliação envia a entrada revisada ao executor escolhido. Ela não repete a ferramenta original.

O teste [trace_window.py](../tests/trace_window.py) faz esse percurso usando um servidor local com respostas fixas. Em Linux com WebKitWebDriver, Xvfb, janela e CLI compiladas, rode `xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/trace_window.py`. O teste também reabre a ADE, compara dois workspaces e confere o conteúdo da suíte exportada.

## O que fica guardado

- A leitura e a seleção ocorrem na janela. **Descartar**, trocar o arquivo ou fechar a importação libera a seleção. Nenhum desses passos cria um caso, aciona ferramentas ou envia o arquivo a um provedor. O arquivo de origem continua no disco de quem o escolheu.
- A prévia oculta alguns padrões de credenciais. Confira dados pessoais, nomes privados, URLs e texto livre antes de salvar. Veja [como revisar um relato](relatos-de-suporte.md).
- O workspace guarda o nome, a entrada e o esperado revisados com um novo identificador de caso. **Guardar IDs de origem neste projeto** também salva `traceId` e `spanId`, por escolha explícita. Os IDs não acompanham o pedido de avaliação nem a exportação da suíte `ade.eval-suite/1`. Metadados de serviço, erros, nome do arquivo e demais spans ficam fora do caso.
- Edite o caso e desmarque a opção para retirar os IDs ou use **Remover caso**. A limpeza de execuções não exclui casos do Laboratório. Avaliações, execuções anteriores, cópias de segurança e arquivos exportados têm ciclos de retenção próprios.

## Subconjunto aceito

A entrada segue o [mapeamento JSON do OTLP](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding) e usa um subconjunto dos [atributos GenAI do OpenTelemetry](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/). Envie um único documento JSON UTF-8 com até 4 MiB e 2.000 operações em `resourceSpans[].scopeSpans[].spans[]`. Reduza a exportação se ultrapassar esses limites.

| Dados | Leitura |
| --- | --- |
| Identidade e árvore | `traceId` com 32 dígitos hexadecimais, `spanId` e `parentSpanId` com 16. IDs formados apenas por zeros são inválidos. Raiz com pai ausente ou vazio. O vínculo considera o mesmo trace e independe da ordem. Ciclos e duplicatas no trace interrompem a importação. Um pai fora do recorte gera um aviso. |
| Nome e resultado | `name`, `status.code` (0, 1, 2 ou os nomes `STATUS_CODE_*` do protocolo), `status.message` e `error.type`. Estado ausente ou desconhecido aparece como **Sem estado**. |
| Duração | Diferença entre `endTimeUnixNano` e `startTimeUnixNano` em milissegundos. Use strings decimais de nanossegundos para preservar a precisão. Relógios ausentes, zerados ou invertidos deixam a duração desconhecida. |
| Modelo e consumo | `gen_ai.operation.name`, `gen_ai.response.model` ou `gen_ai.request.model`, `gen_ai.usage.input_tokens` e `gen_ai.usage.output_tokens`. Contagens inteiras seguras, inclusive zero. Um traço indica que o valor é desconhecido. |
| Mensagens | `gen_ai.input.messages` e `gen_ai.output.messages` com listas em JSON textual ou `arrayValue` e `kvlistValue` até oito níveis. Partes `type=text` com `content` na última mensagem `user` e na primeira `assistant`. |
| Ferramentas | `gen_ai.tool.name`, `gen_ai.tool.call.arguments` e `gen_ai.tool.call.result` em texto. Argumentos JSON podem ser serializados como `stringValue`. |

Atributos usam pares `key` e `value` do OTLP, com `stringValue` para texto e `intValue` ou um decimal textual para contagens. A ADE omite campos de texto acima de 8.192 unidades UTF-16 e indica dados ausentes ou desconhecidos. Não interpreta eventos adicionais, metadados do recurso ou escopo, conteúdo multimídia, logs, métricas, JSON por linha ou protobuf binário. Ingestão contínua e diagnóstico aprofundado de RAG ficam para entregas posteriores.
