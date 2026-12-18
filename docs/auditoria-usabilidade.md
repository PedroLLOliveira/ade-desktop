# ADE Desktop sob a perspectiva de quem chega pela primeira vez

O primeiro objetivo foi produzir um teste para altitude negativa sem chave de API. A demonstração funciona quando preparada. O ponto de maior atrito é descobrir como sair do editor e chegar a essa preparação.

## O que aconteceu na janela

Linux, WebKitGTK, perfil temporário, janela de 1280 × 720. Usei o executável local que exibe 0.4.3. Os cinco manifestos conferidos por npm run check:version indicam 0.5.0. As observações de interface precisam ser repetidas na distribuição 0.5.0. Prioridades refletem impacto estimado, sem pesquisa com usuários externos.

| Prioridade | O que fiz e o que encontrei | Como verificar a melhoria |
| ---|---|---|
| Alta | Escrevi uma tarefa, abri Ver contexto, voltei com Esc e pressionei Ctrl+L. O texto sumiu sem confirmação. Em src/lib/store.ts, newTask recria a tarefa. | Repetir o atalho com texto e anexos. Deve ser possível retomar o rascunho inteiro ou cancelar o descarte. Testar também o botão +. |
| Alta | Escolhi Explorar projeto de exemplo. O editor mostrou orbita.mjs. As instruções estavam na aba secundária README.md. A dica do agente ensinava Ctrl+I para editar um trecho. | A primeira tela do exemplo deve oferecer “Criar meu primeiro teste” e indicar que a demonstração é local e executa um roteiro fixo. |
| Alta | A tarefa do exemplo abriu em Personalizado, Claude Code, Sem perfil e Somente leitura. A prévia dizia para não executar comandos. | No exemplo, mostrar o que falta para usar o roteiro local. Após aprovação, oferecer a tarefa pronta em cópia isolada, sem iniciar processos automaticamente. |
| Alta | Abri Configurações. Importar e revisar começou em y ≈ 1020, cerca de 300 px abaixo da janela. Antes dele vieram fonte, indexação e política dos agentes. | Dar acesso direto à revisão pelo exemplo, sem exigir que a pessoa encontre “Arquivo versionável”. |
| Alta | Revisei 751 caracteres de JSON e confirmei a importação no diálogo nativo. O agente Órbita apareceu na lista. Ao usar Ctrl+L, Claude Code continuou selecionado. | Mostrar “Configuração importada” com a ação “Usar Órbita nesta tarefa”. Preservar preferências em outros projetos. |
| Alta | Sem confiança, Ver contexto mostrou o bloqueio e Executar tarefa desabilitado. Para resolver precisei sair da prévia. | Oferecer “Revisar confiança” dentro da prévia e voltar ao mesmo pedido após a decisão. Manter autorização explícita. |
| Média | A revisão da configuração apresentou JSON editável. Para entender o que rodaria, precisei relacionar adapters, agents e profiles. | Mostrar comando, arquivos utilizados, acesso de escrita e verificação em linguagem direta. Manter JSON disponível para inspeção. |
| Média | Na mesma jornada encontrei Modo restrito, Execução restrita, Revisar confiança do projeto e Confiar no workspace. | Usar “Projeto restrito” e “Revisar permissões” de forma consistente. Explicar separadamente permissão do projeto e acesso da tarefa. |
| Média | A prévia expôs read, search, capacidades, isolamento e snapshot antes de eu resolver o bloqueio. | Apresentar primeiro o impedimento, depois arquivos enviados, comandos e destino das mudanças. Deixar a lista completa expansível. |
| Média | Na janela de 1280 px, com explorador e agente, a linha 11 do próprio exemplo ficou cortada à direita. | Testar o exemplo com quebra de linha ou linhas menores. Indicar Alt+Z junto ao editor quando houver rolagem horizontal. |
| Média | Em Configurações, Esc manteve a página aberta. A barra inferior ainda mostrava linha, coluna e JavaScript. | Incluir “Voltar ao editor” visível e verificar se o arquivo e o cursor são preservados. Exibir dados pertinentes à página ativa. |

## Antes de abrir o aplicativo

- O README aponta para 0.4.0. O primeiro comando de verificação deixa uma aspa aberta e o bloco Markdown também fica aberto. Copiar o comando deixa o shell esperando continuação. Corrigir e testar as instruções em um terminal limpo com o pacote publicado.
- O script scripts/start-linux.sh escolhe entre artefato e release local antes de iniciar o modo de desenvolvimento. Isso explica como é possível testar uma interface antiga mesmo após mudar o código. Mostrar versão e caminho ao iniciar pelo script. Distinguir versão publicada, binário local e código em desenvolvimento.

## Comparação por tarefa

- **Começar uma tarefa.** O [tutorial do VS Code](https://code.visualstudio.com/docs/agents/agents-tutorial) oferece acesso aos agentes pela tela inicial, barra de título e paleta. O ADE já expõe o painel. Falta ligar o exemplo à tarefa correta dentro dele.
- **Encontrar uma opção.** O [IntelliJ IDEA](https://www.jetbrains.com/help/idea/settings-preferences-dialog.html) permite localizar opções por busca e categorias. No ADE, o campo superior anuncia busca de comandos. Para o exemplo, um botão direto de importação resolve o problema mais imediato.
- **Conferir antes de gravar.** Vale preservar a cópia isolada do ADE, a inspeção dos testes e a aplicação explícita. A melhoria mais útil seria indicar durante cada etapa onde está o arquivo e quando a pasta original será modificada.

## Cobertura e lacunas

Passaram 15 testes unitários e os 11 cenários de desktop, incluindo edição, conflitos externos, seleção, revisão, conversas, agentes, laboratório, conexão remota simulada, adaptadores e carga. O servidor gráfico virtual precisou usar Mesa após uma falha de inicialização com NVIDIA. Isso não comprova defeito no ADE.

O teste tests/tutorial_window.py chama saveConfig e trust antes de abrir a janela. Adicionar um cenário que comece em perfil vazio, use a interface para importar, confirme a confiança e termine conferindo o arquivo na pasta original. Repetir em 1280 × 720 e com teclado. Medir quantas pessoas concluem sem instruções externas, tempo até a primeira proposta e se conseguem explicar onde o arquivo foi gravado.

Ficaram fora da validação a instalação do pacote publicado, Windows, leitor de tela, serviços pagos e infraestrutura remota real. A comparação externa foi documental.

## Segunda auditoria — da tarefa ao pedido de correção

**Veredito.** A revisão permite anotar linhas, mas o desenvolvedor precisa transportar os comentários e, no caso testado, reconstruir a proposta para que o agente consiga trabalhar sobre ela. Esse é o principal bloqueio para usar o ADE em ciclos de revisão.

### Cenário reproduzido

Usei a janela do ADE 0.4.3 no Linux, uma cópia temporária do Órbita, projeto previamente autorizado e dois agentes do runtime integrado com provedor HTTP local simulado. Automatizei a interação com WebKitWebDriver. O simulador forneceu respostas programadas e registrou as mensagens recebidas. O ADE executou de fato o fluxo, as ferramentas de arquivo, a revisão e a aplicação. O teste mede a passagem de contexto e o estado dos arquivos. Não mede a qualidade de um modelo real.

| Ação do desenvolvedor | Resultado observado |
|---|---|
| Pedir ao Atlas que planeje a validação de altitude e acione o fluxo | A conversa retornou o plano. Precisei abrir Fluxos e iniciar manualmente. Não encontrei ação para iniciar um fluxo com a conversa atual. |
| Criar em JSON e executar um fluxo de análise e implementação | A primeira etapa não recebeu o marcador ORBITA731 do plano inicial. A segunda recebeu PLANO841 da análise interna do fluxo. A dependência funcionou dentro do fluxo. |
| Aprovar a segunda etapa e pedir que aceite altitude zero | Abri a execução pelo botão de estado da etapa. O ajuste AJUSTE951 chegou ao provedor no turno seguinte. A mensagem durante execução só aparece para o runtime integrado em src/ui/Runs.tsx. |
| Revisar src/limite.mjs antes de aplicar | A comparação mostrou a nova função. Comentei a linha 1 pedindo a troca de nome e a linha 2 pedindo validação de NaN. Os comentários permaneceram após atualizar a revisão. |
| Voltar a Execuções e enviar “Confira a revisão e corrija os comentários” | O provedor recebeu a proposta em texto e a instrução anterior de aceitar zero. Nenhum dos comentários REV621 e REV622 chegou. Não havia ação de envio na revisão. |
| Pedir ao agente que leia o arquivo proposto | A ferramenta de leitura retornou arquivo inexistente na nova cópia de trabalho. O arquivo ainda não tinha sido aplicado ao projeto original. |
| Reenviar manualmente o código e os dois comentários | O simulador solicitou a escrita da nova versão. Revisei a alteração e confirmei “Aprovar e gravar”. O arquivo só apareceu no original depois da aprovação. O Node confirmou que a função aceita zero e rejeita valor negativo, NaN e infinito. |

### O que corrigir primeiro

1. **Enviar comentários selecionados ao agente.** Mostrar uma prévia com arquivo, versão, lado da alteração, linha, trecho e pedido. Exigir confirmação e distinguir pendentes, enviados e resolvidos. Uma anotação privada deve poder ficar de fora.
2. **Continuar a partir da proposta revisada.** Criar uma nova tentativa isolada com os arquivos daquela versão. Preservar a anterior para comparação. Se o original mudou, sinalizar conflito. O usuário deve poder pedir ajustes sem aprovar código incompleto.
3. **Iniciar fluxo a partir da tarefa.** Oferecer “Executar fluxo” na conversa com seleção do fluxo, prévia dos dados transferidos e confirmação. Manter vínculo navegável entre conversa, etapas e revisão.
4. **Pedir ajuste na própria etapa.** Tornar a ação visível e indicar se o pedido está na fila ou já foi entregue. Para agentes sem suporte, explicar a limitação e oferecer outra tentativa.
5. **Melhorar as anotações.** Em src/ui/Review.tsx, a anotação geral usa linha 0 e a lista imprime L seguido do número. O registro em store.rs também não distingue linhas antigas e novas com o mesmo número. Usar “Arquivo inteiro” e identificar o lado da alteração. Esses dois pontos foram identificados no código.

### Critério de conclusão

Repetir o cenário sem copiar texto entre telas. Conferir que a primeira etapa recebeu o plano autorizado, o ajuste chegou uma única vez, a nova tentativa consegue ler o arquivo proposto, só os comentários selecionados chegaram ao provedor e a pasta original permanece intacta até a aprovação. Comparar as duas versões e repetir os quatro testes. Validar também com agente externo e múltiplos arquivos antes de generalizar.

[Ver as 11 capturas da execução do Órbita](fluxo-orbita.md)
