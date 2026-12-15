# Confiança do workspace

A política abaixo vale para a janela Tauri e a CLI, incluindo instâncias com o mesmo `ADE_HOME`. A revogação exige que tarefas e fluxos tenham terminado. Pedidos de interação pendentes mantêm a tentativa ativa. Cancele ou conclua as tentativas e aguarde as finalizações e a reconciliação dos artefatos. Operações em despacho, como uma gravação remota ou a partida de um processo, podem exigir que a revogação seja repetida.

| Recurso | Workspace restrito | Depois de confiar | Depois de revogar |
| --- | --- | --- | --- |
| Editor, configuração e histórico | Leitura, edição local e consulta a execuções registradas | Mesmas ações, com execução disponível conforme a política | Edição local, configuração e histórico seguem disponíveis |
| Terminal local e em outros ambientes | Abertura bloqueada | PTY disponível para o ambiente configurado | Entrada e tamanho bloqueados no PTY antigo. A ADE encerra seus processos do workspace, inclusive os identificados por outra instância |
| Git e revisão | Git, revisão de cópias e aplicação bloqueados | Operações conforme a política. Commit e aplicação usam a prévia revisada | Prévia antiga perde a validade. Após reconfiar, gere uma nova prévia |
| LSP e depuração | Inicialização e chamadas bloqueadas | Servidores configurados recebem documentos e solicitações | A ADE encerra servidores do workspace. Após reconfiar, abra uma nova sessão de depuração |
| Remoto, extensão, SSH, WSL e Dev Containers | Conexão, arquivos e processos mediados pela ADE bloqueados | O destino configurado e a chave da conexão delimitam as operações de arquivos | Reconecte para obter outra chave, inclusive para anexar documentos. Escritas já concluídas continuam no destino |
| Perfis e MCP | A execução fica bloqueada. A composição pode ler anexos locais para a prévia | Política, capacidades e decisões da tentativa controlam o despacho. Cada verificação do perfil pede autorização | Novas tentativas e pedidos passam pela geração de confiança atual |
| Agentes filhos e fluxos | Despacho bloqueado | Delegação herda a política aplicável e o cancelamento do pai. A execução respeita aprovações de etapas | Tarefas na fila e fluxos aguardando decisão impedem revogar. Depois de reconfiar, inicie um fluxo com decisões novas |

A janela consulta a confiança registrada ao preparar uma tarefa e durante a reconciliação periódica. A CLI pode consultá-la com `ade trustStatus -` e o JSON `{"workspace":"ID"}`. Para autorizar explicitamente o checkout atual após uma revogação, passe `directApproved: true` e o `trustEpoch` atual em `directTrustEpoch` no pedido `start`. Uma retomada nativa anterior à revogação exige iniciar uma sessão com transferência de contexto.

Se a configuração do ambiente de uma tentativa mudar, verificações avulsas e avaliadores por comando exigem uma nova tarefa. A prévia conserva o ambiente registrado para inspeção.

A ADE encerra os processos locais que gerencia e solicita a remoção dos contêineres que abriu. Os adaptadores de execução e os ambientes aplicam suas próprias permissões de arquivos, rede e credenciais. Processos que se desanexam da sessão de transporte e alterações já realizadas no destino exigem verificação no ambiente de execução.

Os testes usam pastas descartáveis e dados sintéticos. O teste nativo verifica as mudanças de confiança entre a janela e a CLI. Os testes Rust exercitam duas instâncias, revogação com fila e pedidos pendentes, encerramento de PTY local, prévias Git e nova confirmação no modo direto. O roteiro de protocolos confirma o encerramento do LSP e do depurador via CLI por outra instância. Os roteiros SDK e SSH verificam leitura e escrita em um destino descartável, rejeição de chaves antigas e efeitos persistentes no destino. A cobertura de revogação em WSL nativo e Dev Containers depende de testes nesses ambientes. [Janela](../tests/trust_window.py) · [Testes de execução](../crates/ade-core/tests/executions.rs) · [LSP e DAP](../tests/protocols.py) · [SDK](../tests/sdk.py) · [SSH](../tests/ssh_local.py)
