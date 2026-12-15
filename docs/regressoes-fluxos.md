# Medir regressões em fluxos

A suíte versionada executa dois casos sintéticos de manutenção de arquivos JSON. Em cada caso, um agente único e o fluxo de planejamento, implementação e revisão partem do mesmo commit, recebem o mesmo objetivo e são avaliados pelo mesmo teste. Os executores locais simulam dois provedores independentes. As métricas simuladas de uso exercitam o registro de tokens e custo.

Rode a suíte com a CLI compilada.

```sh
python3 tests/flow_regression.py --report .local/validation/flow-regression.json
```

`ADE_BIN` seleciona a CLI quando ela está em outro caminho. O CI de Linux usa a mesma suíte e guarda o JSON como artefato `flow-regression` associado ao commit, com retenção de 14 dias.

## Como interpretar

- `single` e `flow` usam a saída do teste versionado, a versão do diff, a lista de caminhos alterados, o commit-base e o estado do checkout. A opinião do agente revisor serve à revisão humana.
- `missingHandoff` envia apenas o objetivo à implementação. A execução pode chegar ao fim, mas o teste deve reprovar a entrega. `regressionDetected` confirma que essa mudança na seleção produziu uma regressão observável.
- `executorFailure` força uma falha controlada na implementação. `selectiveRetry` troca o executor e precisa preservar a tentativa de planejamento. Os totais da repetição contam apenas as novas tentativas. Os IDs das tentativas reaproveitadas continuam no relatório.
- `reviewDecisions` conta aprovações necessárias. O modo local simula essas decisões. Tempo é o observado em cada execução. `flowMinusSingle` registra a diferença entre as estratégias e `sameDiff` compara as versões dos diffs. Totais de tokens e custo ficam nulos quando o executor omite uma parcela do uso.

O relatório inclui versões, hashes e referências aos workspaces, fluxos, tentativas e verificações. Para inspecioná-los após a rodada, forneça `--state-dir` com um diretório novo. Cada subdiretório do caso guarda seu próprio `state`, que pode ser aberto com `ADE_HOME`. A retenção da ADE continua aplicável a esse estado. Sem a opção, a suíte remove os workspaces temporários. O artefato do CI contém só os diagnósticos e metadados, sem prompts, respostas, patches, logs ou credenciais.

## Provedores autenticados

Rode esta modalidade explicitamente com dados sintéticos, referências já cadastradas no cofre do sistema e preços por milhão de tokens. O teto em dólares é dividido entre as duas tarefas, a execução individual e as três etapas do fluxo. Cada etapa também limita tempo, tokens e turnos. Os custos dependem dos preços declarados e do uso informado pelo provedor.

```json
{
  "providers": [
    {
      "id": "provedor-a",
      "url": "https://a.example.invalid/v1",
      "credential": "referencia-a",
      "inputPrice": 1,
      "outputPrice": 2
    },
    {
      "id": "provedor-b",
      "url": "https://b.example.invalid/v1",
      "credential": "referencia-b",
      "inputPrice": 1,
      "outputPrice": 2
    }
  ],
  "roles": {
    "planner": { "provider": "provedor-a", "model": "modelo-de-planejamento" },
    "writer": { "provider": "provedor-b", "model": "modelo-de-implementacao" },
    "reviewer": { "provider": "provedor-a", "model": "modelo-de-revisao" }
  }
}
```

```sh
python3 tests/flow_regression.py \
  --real-config .local/provedores.json --max-cost-usd 0.50 \
  --report .local/validation/flow-regression-authenticated.json
```

O roteiro mostra cada prévia e espera autorização humana para a transferência. A comparação autenticada executa o agente único e o fluxo completo. A injeção de regressão e falha roda com os executores controlados. A suíte preserva o checkout inicial e deixa o diff disponível para revisão no estado local retido.
