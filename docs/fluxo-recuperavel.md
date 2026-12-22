# Recuperação de fluxo com três destinos

O [relatório do DEB v0.6.0-rc.1](evidencias/v0.6.0-rc.1/fluxo-recuperavel.json) registra a revisão, o hash da CLI extraída, o hash do roteiro, o executor de cada tentativa, a seleção transferida e o hash do diff final. O hash da CLI confere com o [manifesto da distribuição](https://github.com/PedroLLOliveira/ade-desktop/releases/download/v0.6.0-rc.1/distribution.json). O cenário usa a rota sintética `/healthz` e a suíte versionada [rotas](../tests/fixtures/flow-regression/suite.json).

## O que passou no Linux

| Momento | Resultado verificado |
| --- | --- |
| Interrupção | O plano já tinha um checkpoint. Outro ramo aguardava uma resposta quando o teste encerrou o controlador. A próxima instância recusou retomar sem conferir o possível efeito anterior. |
| Retomada | A ADE reaproveitou o plano, repetiu o ramo interrompido após a reconciliação e registrou as duas tentativas. |
| Troca de executor | O primeiro executor de implementação falhou. O novo recebeu outro pedido de aprovação. O token anterior foi rejeitado e os dois ramos concluídos foram reaproveitados. |
| Transferência | O implementador recebeu resposta e critérios do plano. O revisor recebeu somente patch e verificações. O histórico referencia cada item e a versão utilizada. |
| Aplicação | O checkout permaneceu limpo até a revisão. Após reiniciar, a CLI recusou uma aprovação obsoleta, aplicou a versão verificada e alterou somente `routes.json`. O teste passou na cópia isolada e no projeto final. O índice Git permaneceu intacto. |

Toda a rede do cenário é de loopback. Dois servidores conferem credenciais descartáveis diferentes, criadas no cofre temporário. Um terceiro responde localmente sem segredo. As respostas são programadas e as aprovações são simuladas. Isso cobre a orquestração e a separação dos destinos. A prova com dois provedores externos, inferência local real e uma pessoa aprovando a execução continua separada.

## Como reproduzir

Em Linux, use Python 3, Git, Node.js, D-Bus, GNOME Keyring, Xvfb e WebKitWebDriver. Aponte `ADE_APP` e `ADE_BIN` para os binários extraídos do mesmo pacote. Execute o roteiro da revisão que contém o teste. Se usar um pacote de outra revisão, defina `ADE_BUILD_COMMIT` com o commit do pacote e compare `cliSha256` com o manifesto da tag.

```sh
ADE_RECOVERY_REPORT=.local/validation/flow-recovery.json bash scripts/test-credentials-linux.sh
```

O [roteiro](../tests/flow_recovery_native.py) cria um projeto Git temporário, injeta as credenciais em um barramento isolado e as remove ao concluir. Nenhuma conta externa é necessária. Os testes complementares de [orçamento](../tests/flow_budget.py) e [duas janelas](../tests/flow_windows.py) cobrem falha de rede, HTTP 429, cancelamento de agente filho e reserva pendente.
