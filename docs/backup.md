# Backup e restauração

Feche a janela da ADE e finalize as CLIs que usam o mesmo diretório de dados. Use uma pasta de destino nova, com pai existente.

```sh
ADE_HOME=/dados/ade ade backup /copias/ade-2026-12-15
ADE_HOME=/dados/ade-restaurada ade restore /copias/ade-2026-12-15
ADE_HOME=/dados/ade-restaurada ade bootstrap
```

O backup contém o banco SQLite, incluindo as configurações, os fluxos e o histórico, e os artefatos em `runs`, como resultados, verificações, patches e snapshots. A restauração valida o banco e compara a lista de arquivos e seus hashes com o manifesto antes de disponibilizar o destino. Preserve a cópia original até conferir os projetos e as sessões restauradas.

Os caminhos para raízes, arquivos externos e destinos remotos permanecem como registrados. Reponha esses arquivos separadamente. As operações que dependem de uma worktree ativa precisam do ambiente original. As credenciais gerenciadas pelo cofre do sistema precisam estar disponíveis no dispositivo que abrir a restauração. Prompts, configurações e artefatos podem conter dados sensíveis, inclusive segredos digitados como texto. Guarde o backup em local com acesso restrito. No Windows, o diretório herda as permissões da pasta pai.

## Ao atualizar da v0.5.0 ou anterior

Essas versões ainda não oferecem `ade backup`. Feche todas as janelas e CLIs e copie a pasta de dados completa para um local privado antes de abrir o candidato. Também guarde os projetos à parte. A pasta de dados é a indicada por `ADE_HOME` ou pelo campo `home` de `ade bootstrap` da versão antiga. Não publique a saída desse comando. Para testar sem migrar o histórico principal, inicie a nova versão com `ADE_HOME` apontando para uma pasta vazia.

Se precisar voltar, feche o candidato, reinstale a versão anterior e aponte `ADE_HOME` para uma cópia do estado que guardou antes da migração. Confira o histórico e as edições antes de retomar qualquer operação interrompida. Guarde o perfil migrado em separado.

## Versão do esquema

A ADE usa `PRAGMA user_version`. O esquema 1 formalizou o histórico e as sessões. O esquema 2 associa tentativas a tarefas e o esquema 3 acrescenta os comentários de revisão com respostas. A ADE reconhece também o formato legado 0. Antes de migrar um banco existente, cria uma cópia consistente em `ade-schema-<versão anterior>-*.sqlite3`. Essa cópia cobre o banco e pode ser inspecionada com a versão anterior da ADE em um diretório separado. Para incluir os artefatos, faça também um backup completo antes de atualizar.

Versões futuras do esquema devem adicionar uma migração ordenada e manter os passos anteriores. Um banco de versão superior é recusado antes das alterações de esquema. Falhas de cópia ou restauração preservam o estado original. Uma interrupção forçada pode deixar uma pasta temporária `.ade-backup-*` no diretório pai do destino.
