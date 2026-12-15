# Avaliação de projeto com a ADE

A suíte [suite.json](suite.json) usa o formato `ade.eval-suite/1`. Ela contém a versão da suíte, o prompt e os casos do Laboratório. Cada caso tem `id`, `name`, `input` e `expected`. Os critérios são aplicados a todos os casos. Cada critério identifica seu avaliador, sua versão e se bloqueia o check. Use `blocking: false` para registrar apenas um diagnóstico.

## Rodar e comparar

Abra a raiz Git do projeto com a ADE e autorize o workspace. Use um diretório de estado exclusivo ao rodar no CI. Gere um JSON que associe cada ID de caso à resposta da aplicação. Para experimentar o exemplo, use `{"marte":"Marte","terra":"Terra"}`.

```sh
ws=$(ade open "$(jq -nc --arg root "$PWD" '{roots:[$root]}')" | jq -r .id)
ade trust "$(jq -nc --arg ws "$ws" '{workspace:$ws,trusted:true}')"

jq -n --arg ws "$ws" --slurpfile suite examples/avaliacao/suite.json \
  --slurpfile responses respostas.json \
  '{workspace:$ws,suite:$suite[0],responses:$responses[0]}' |
  ade eval-suite - > referencia.json
```

Em outro commit, passe o relatório anterior como campo `reference` junto da suíte e das novas respostas.

```sh
jq -n --arg ws "$ws" --slurpfile suite examples/avaliacao/suite.json \
  --slurpfile responses respostas.json --slurpfile reference referencia.json \
  '{workspace:$ws,suite:$suite[0],responses:$responses[0],reference:$reference[0]}' |
  ade eval-suite - > avaliacao.json
```

O comando informa um relatório `ade.eval-report/1` em stdout. Ele inclui o commit lido na raiz selecionada, as versões da ADE, da suíte e dos avaliadores, além de hashes da configuração. A comparação usa os IDs do caso e do critério. Alterações na entrada, no resultado esperado ou na versão ou definição do avaliador aparecem como `notComparable`. Uma mudança de aprovação para reprovação em um critério comparável aparece como `regression`. O relatório lista critérios removidos e os motivos disponíveis. Prompts, respostas, logs de comandos, chaves e justificativas textuais de modelos ficam fora do relatório publicável.

| Saída | Estado | Significado |
| --- | --- | --- |
| `0` | `passed` | Critérios obrigatórios aprovados. Os diagnósticos podem registrar falhas. |
| `1` | `regression` ou `failed` | Critério obrigatório reprovado, com ou sem regressão comparável. |
| `2` | `infrastructureError` | Configuração, infraestrutura ou execução indisponível para um critério obrigatório. |
| `3` | `inconclusive` | Suíte cancelada ou critério obrigatório sem resposta ou decisão. |

Na mesma execução, falha de infraestrutura tem prioridade sobre resultado inconclusivo, que tem prioridade sobre reprovação. Consulte os resultados individuais para ver todos os estados.

## Importar e exportar do Laboratório

Salve o prompt e os casos na janela. `suiteExport` usa a versão de prompt mais recente ou o ID em `promptVersion`. Se os critérios vierem de uma importação anterior, eles serão preservados na exportação. Passe `criteria` para escolher outros critérios. O padrão é um critério obrigatório que busca o trecho esperado.

```sh
jq -n --arg ws "$ws" '{workspace:$ws,version:"1.0"}' | ade suiteExport - > suite.json
jq -n --arg ws "$ws" --slurpfile suite suite.json \
  '{workspace:$ws,suite:$suite[0]}' | ade suiteImport -
```

A importação adiciona ou atualiza casos pelo ID, salva o prompt como versão e preserva as avaliações existentes. Reabra o workspace para carregar as alterações na janela. O Laboratório avalia um critério por rodada. Use a CLI para avaliar todos os critérios da suíte juntos.

## Avaliadores e autorização

Sem flags, apenas `{"kind":"contains"}` pode avaliar respostas informadas pelo projeto. Esse modo não inicia agentes nem comandos de avaliação e não faz chamadas externas.

- `{"kind":"command","command":"node avaliar.mjs"}` exige `--allow-command` e a política **Comandos** do workspace. O avaliador recebe `input`, `expected` e `response` em stdin em uma cópia temporária do projeto. Saídas 0, 1 e 3 significam aprovação, reprovação e resultado inconclusivo. Outros códigos são falhas de infraestrutura. Autorize apenas programas de confiança. O processo local pode acessar a rede e herda o ambiente do executor.
- `{"kind":"model","judge":"meu-avaliador"}` exige `--allow-network`. Com a mesma flag, é possível omitir `responses` e passar `agent` para gerar as respostas a partir do prompt. Use agentes do Runtime ADE sem documentos anexados, com provedor HTTPS, referência de credencial no cofre, preços configurados e limite de custo por tentativa. A ADE desabilita ferramentas para esses agentes durante a suíte. Cadastre a chave no cofre do sistema pelo fluxo de credenciais da ADE. Guarde apenas sua referência na configuração e revise os casos antes de autorizar chamadas pagas.

## Exemplo para GitHub Actions

Execute depois das etapas que instalam a CLI e geram `respostas.json`. Salve uma referência aprovada em `.ade/referencia.json` se precisar distinguir regressões de reprovações sem histórico. A opção `ref` usa o commit do PR como revisão avaliada, e o artefato fica disponível mesmo quando a avaliação bloqueia o check. [Checkout](https://github.com/actions/checkout) · [Artefatos do GitHub Actions](https://docs.github.com/en/actions/tutorials/store-and-share-data)

```yaml
permissions:
  contents: read

steps:
  - uses: actions/checkout@v6.1.0
    with:
      ref: ${{ github.event.pull_request.head.sha }}
      persist-credentials: false

  # Instale ade e gere respostas.json com o executável do projeto.

  - name: Avaliar o projeto
    shell: bash
    run: |
      export ADE_HOME="$RUNNER_TEMP/ade-eval"
      ws=$(ade open "$(jq -nc --arg root "$PWD" '{roots:[$root]}')" | jq -r .id)
      ade trust "$(jq -nc --arg ws "$ws" '{workspace:$ws,trusted:true}')"
      jq -n --arg ws "$ws" --slurpfile suite .ade/suite.json \
        --slurpfile responses respostas.json --slurpfile reference .ade/referencia.json \
        '{workspace:$ws,suite:$suite[0],responses:$responses[0],reference:$reference[0]}' |
        ade eval-suite - > avaliacao.json

  - uses: actions/upload-artifact@v6.0.0
    if: ${{ !cancelled() && hashFiles('avaliacao.json') != '' }}
    with:
      name: avaliacao-${{ github.event.pull_request.head.sha }}
      path: avaliacao.json
```

O workflow da ADE valida os dois resultados com commits sintéticos. O primeiro passa e vira referência. O segundo altera uma resposta e precisa retornar código 1 com regressão. Os dois relatórios são arquivados.
