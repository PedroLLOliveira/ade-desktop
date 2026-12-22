# Inspecionar um servidor MCP

Em **Configurações → Adaptadores**, salve um adaptador do tipo **mcp**, selecione-o e abra **Inspecionar MCP**. Ative **Comandos e MCP para agentes** nas permissões e autorize a execução de processos no workspace. Não é necessário configurar um provedor nem enviar um prompt.

1. Confira o comando salvo e a raiz ativa do workspace e escolha o ambiente. A janela descarta os parâmetros e a autorização anterior ao trocar de ambiente ou consultar o catálogo novamente. **Consultar catálogos** autoriza iniciar o comando salvo nesse destino. Assim como uma execução do Runtime ADE, um processo local pode acessar os arquivos e a rede disponíveis ao usuário; a consulta não é uma sandbox.
2. Confira servidor, versão, protocolo negociado e capacidades. Expanda **Capacidades e catálogos** para ver ferramentas, recursos, templates de recursos e prompts. A consulta não lê o conteúdo dos recursos nem executa os prompts.
3. Selecione a ferramenta e confira descrição e **Schema de entrada**. Edite **Parâmetros JSON** e use **Validar parâmetros**. Esse botão reconecta ao servidor e valida o objeto sem chamar a ferramenta.
4. Para executar, marque a autorização e clique em **Executar chamada de teste**. A autorização vale para uma chamada com aqueles parâmetros e é desmarcada após o envio. A ADE reconecta, compara destino e catálogo e repete a validação antes de enviar `tools/call`. Se algo mudou, consulte novamente. Uma ferramenta pode produzir efeitos externos mesmo ao informar falha.
5. Confira o resultado formatado. **Revisar e exportar relatório** abre um texto editável com catálogo, entrada e saída. A ADE aplica o filtro inicial dos relatos de execução e oculta campos como `password`, `token` e `apiKey`. Revise o que restou antes de escolher uma pasta. Cancelar essa revisão não grava arquivo.

O inspetor aplica confiança, ativação do adaptador e ambiente, permissão de comandos, exigência de contêiner e política offline. O limite de inspeções simultâneas usa o valor de concorrência configurado. Ele verifica o comando salvo, a raiz, o ambiente, a política, a época de confiança e o catálogo da consulta; não aceita um comando enviado pelo formulário. A mudança de configuração bloqueia o uso da consulta anterior antes de iniciar outro comando.

Cada operação mantém um processo temporário por até 10 segundos, encerrando sua árvore ao concluir, falhar, cancelar ou fechar o inspetor. Não há sessão MCP persistente entre consulta, validação e chamada: ferramentas que dependem de estado de sessão precisam de um servidor que reconstitua esse estado ao conectar. **Cancelar inspeção** interrompe a espera e encerra o processo; não desfaz uma chamada já entregue. Confira efeitos antes de repetir após falha, cancelamento ou timeout.

## Diagnóstico e dados

O resultado separa inicialização, transporte/resposta inválida, negociação, schema/parâmetros, execução, timeout e cancelamento. A ADE não mostra o stderr nem mensagens de erro JSON-RPC do servidor, que podem conter segredos. Um resultado `isError: true` aparece como erro da ferramenta e conserva a resposta para revisão na janela.

Catálogos, parâmetros e resultados ficam na memória da janela; a consulta não cria uma execução, eventos persistidos ou arquivos de protocolo. O relatório só é escrito mediante revisão explícita, em um arquivo novo `ade-mcp-<id>.json`, com até 1 MiB. A saída de uma ferramenta pode conter informações privadas mesmo se o servidor declarar que ela é somente leitura. O filtro de exportação não garante a remoção de todos os dados sensíveis.

Os catálogos aceitam paginação, com até 80 itens e 1 MiB por catálogo, e recusam cursores repetidos ou mais de 20 páginas. Parâmetros e schema de entrada têm limite de 64 KiB cada. A validação usa JSON Schema com referências internas; não busca schemas na rede ou no disco. Expressões regulares usam o mecanismo sem backtracking; padrões que exigem extensões desse mecanismo são recusados. A negociação aceita as mesmas versões do Runtime ADE: `2024-11-05`, `2025-03-26`, `2025-06-18` e `2025-11-25`. Pedidos do servidor que exigem capacidades de cliente não anunciadas, como sampling e elicitation, recebem recusa explícita.

## Transporte e próximos passos

Esta entrega inspeciona **stdio**, inclusive quando o comando é lançado em um ambiente já suportado pela ADE. Não conecta diretamente a endpoints MCP HTTP. Para incluir HTTP remoto, o transporte deverá anunciar suas capacidades no SDK, limitar redirecionamentos e destinos, negociar a versão e preservar os mesmos limites, cancelamento, vínculo de destino e revisão. A autenticação deve usar referências ao cofre existente, sem gravar tokens na configuração ou nos relatórios. OAuth exige uma interação de autorização explícita e revogável antes do acesso; não reutilizar silenciosamente credenciais de outro destino.

## Reproduzir a validação

```sh
ADE_BIN=/caminho/ade python3 tests/mcp_inspector.py
ADE_BIN=/caminho/ade ADE_APP=/caminho/ade-desktop \
  xvfb-run -a -s '-screen 0 1600x1000x24' python3 tests/mcp_inspector_window.py
```

As fixtures locais cobrem catálogos paginados, schema com referência interna, referência externa recusada, autorização, efeito simulado, catálogo/destino alterado, incompatibilidade, saída inválida, falha da ferramenta, stderr sensível, timeout e cancelamento, políticas e encerramento de pai e filho. O roteiro da janela cobre seleção, validação, chamada e revisão sanitizada do relatório. Não usa modelo, conta externa ou credencial real.
