# Revisar um relato de suporte

1. Abra **Execuções**, selecione a tentativa relevante e escolha **Exportar**. A janela apresenta o JSON para edição antes de solicitar a pasta de destino.
2. Revise o objetivo, a resposta, os nomes e caminhos de arquivos, as ferramentas e os comandos. A remoção automática cobre alguns padrões de credenciais, blocos de chave privada PEM, autenticação Basic/Bearer, credenciais em URLs e endereços de e-mail. Ela também é aplicada às entradas e respostas usadas para criar casos do Laboratório. Retire dados pessoais, nomes internos, trechos de clientes, URLs privadas e valores que tenham ficado no texto. Preserve o identificador da execução e o campo `format`.
3. Salve em uma pasta adequada. Reabra o JSON salvo e confira o conteúdo antes de anexar o arquivo ao chamado. Se precisar enviar uma captura de tela ou saída de terminal, faça a mesma revisão nesse material.
4. Para criar um caso no **Laboratório de IA** a partir da execução, use **Criar caso**. Revise a entrada e o resultado esperado nas duas telas de confirmação. Use exemplos sintéticos quando precisar compartilhar o caso.

Para investigar uma aplicação externa, [importe um trace local](traces.md) no Laboratório e substitua o conteúdo por um exemplo mínimo antes de salvar. Evite anexar o trace original ao chamado.

Se uma prévia contiver dados que você prefere omitir, cancele e descreva os passos para reproduzir o problema usando um workspace descartável.

## Modelo de relato

Abra uma issue com o modelo **Relatar um problema** e preencha versão da ADE, sistema e arquitetura, instalação, passos, resultado esperado e resultado observado. Reproduza com um projeto sintético quando possível. Para falhas de ferramentas, informe o runtime ou adaptador e a versão da ferramenta. Registre se o problema persiste depois de reabrir o projeto e se há uma tentativa interrompida antes de repetir uma operação com efeitos.

A prévia do relatório inclui `app.version` e `app.os`, além da configuração efetiva da tentativa. O diagnóstico não acrescenta a pasta de dados da ADE, a lista de projetos recentes ou caminhos das ferramentas detectadas. Os campos de conteúdo do relatório ainda podem conter caminhos e dados privados; confira-os manualmente. Relatórios antigos sem `app` continuam válidos. Anexe somente o JSON revisado e capturas ou logs igualmente revisados. Nunca anexe a pasta de dados da ADE, bancos, arquivos `.env`, chaves ou um workspace real inteiro.

## Limpeza do histórico

Em **Configurações**, abra a limpeza de dados para conferir a retenção do workspace e os IDs elegíveis. A operação remove o registro da tentativa, os eventos, os comentários, os artefatos e as cópias gerenciadas pela ADE. Uma sessão arquivada segue a retenção. Fixar a tarefa preserva todas as suas tentativas, inclusive as que trocaram de executor ou sessão. Tentativas referenciadas por fluxos também ficam protegidas. Aguarde a conclusão das tarefas e dos fluxos ativos antes de confirmar.

Os arquivos do projeto, worktrees externas, outros workspaces, relatórios exportados, casos do Laboratório e rascunhos locais permanecem disponíveis. Quando a recuperação de rascunhos está disponível, os rascunhos da janela têm retenção própria de sete dias e podem ser descartados individualmente na área de rascunhos. O descarte do histórico não altera esse prazo.

Na CLI, use `ade purgePreview -` com o ID do workspace para obter o alcance. Envie `confirm: true` e o `token` da prévia a `ade purge -` depois de revisar. Se a seleção mudar, gere outra prévia.

## Como reproduzir a verificação de privacidade

Use uma compilação local e dados descartáveis. Os testes criam diretórios temporários e afirmam o que deve continuar visível depois da limpeza.

| Teste | O que confere |
| --- | --- |
| `xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/privacy_window.py` no Linux | Marcadores sintéticos em documentos, respostas, erros, verificações, títulos e comentários. Confere revisão e cancelamento, caso salvo, conteúdo exportado, remoção dos registros de comentários, visibilidade, respostas, eventos e títulos, pasta da tentativa, dados do outro workspace e cópia já exportada. |
| `cargo test --locked -p ade-core --test executions purge_preview` | Tarefa fixada com troca de executor, arquivamento, fluxo que referencia uma tentativa, execução ativa, outra raiz e confirmação de uma prévia que ficou desatualizada. |
| `cargo test --locked -p ade-core --test executions retention_never` | Preservação da worktree externa usada em modo direto. |
| `python3 tests/contract.py` | Proteção de uma tentativa referenciada por fluxos e indicação de origem removida na linhagem após descartar os checkpoints de teste. |

A conferência do SQLite verifica os registros acessíveis pelo aplicativo. Ela não comprova apagamento físico em páginas livres, arquivos de diário ou backups. Guarde ou remova separadamente as exportações e cópias que você controla.
