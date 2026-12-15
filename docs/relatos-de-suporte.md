# Revisar um relato de suporte

1. Abra **Execuções**, selecione a tentativa relevante e escolha **Exportar**. A janela apresenta o JSON para edição antes de solicitar a pasta de destino.
2. Revise o objetivo, a resposta, os nomes e caminhos de arquivos, as ferramentas e os comandos. A remoção automática cobre alguns padrões de credenciais e endereços de e-mail. Retire também dados pessoais, nomes internos, trechos de clientes, URLs privadas e valores que tenham ficado no texto. Preserve o identificador da execução e o campo `format`.
3. Salve em uma pasta adequada. Reabra o JSON salvo e confira o conteúdo antes de anexar o arquivo ao chamado. Se precisar enviar uma captura de tela ou saída de terminal, faça a mesma revisão nesse material.
4. Para criar um caso no **Laboratório de IA** a partir da execução, use **Criar caso**. Revise a entrada e o resultado esperado nas duas telas de confirmação. Use exemplos sintéticos quando precisar compartilhar o caso.

Se uma prévia contiver dados que você prefere omitir, cancele e descreva os passos para reproduzir o problema usando um workspace descartável.

## Limpeza do histórico

Em **Configurações**, abra a limpeza de dados para conferir a retenção do workspace e os IDs elegíveis. A operação remove o registro da tentativa, os eventos, os comentários, os artefatos e as cópias gerenciadas pela ADE. Uma sessão arquivada segue a retenção. Fixar a sessão ou referenciar a tentativa em um fluxo preserva seu registro. Aguarde a conclusão das tarefas e dos fluxos ativos antes de confirmar.

Os arquivos do projeto, worktrees externas, outros workspaces, relatórios exportados, casos do Laboratório e rascunhos locais permanecem disponíveis. Quando a recuperação de rascunhos está disponível, os rascunhos da janela têm retenção própria de sete dias e podem ser descartados individualmente na área de rascunhos. O descarte do histórico não altera esse prazo.

Na CLI, use `ade purgePreview -` com o ID do workspace para obter o alcance. Envie `confirm: true` e o `token` da prévia a `ade purge -` depois de revisar. Se a seleção mudar, gere outra prévia.
