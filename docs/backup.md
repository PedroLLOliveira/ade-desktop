# Backup e restauração

Feche a janela da ADE e finalize as CLIs que usam o mesmo diretório de dados. Use uma pasta de destino nova, com pai existente.

```sh
ADE_HOME=/dados/ade ade backup /copias/ade-2026-12-15
ADE_HOME=/dados/ade-restaurada ade restore /copias/ade-2026-12-15
ADE_HOME=/dados/ade-restaurada ade bootstrap
```

O backup contém o banco SQLite, incluindo as configurações, os fluxos e o histórico, e os artefatos em `runs`, como resultados, verificações, patches e snapshots. A restauração valida o banco e compara a lista de arquivos e seus hashes com o manifesto antes de disponibilizar o destino. Preserve a cópia original até conferir os projetos e as sessões restauradas.

Os caminhos para raízes, arquivos externos e destinos remotos permanecem como registrados. Reponha esses arquivos separadamente. As operações que dependem de uma worktree ativa precisam do ambiente original. As credenciais gerenciadas pelo cofre do sistema precisam estar disponíveis no dispositivo que abrir a restauração. Prompts, configurações e artefatos podem conter dados sensíveis, inclusive segredos digitados como texto. Guarde o backup em local com acesso restrito. No Windows, o diretório herda as permissões da pasta pai.

## Versão do esquema

A ADE usa `PRAGMA user_version`. O esquema 1 é a primeira versão formal e inclui as tabelas do histórico e de metadados de sessão. A ADE reconhece o formato legado 0 e grava a nova versão na mesma transação das mudanças no esquema. Antes de migrar um banco existente, cria uma cópia consistente em `ade-schema-0-*.sqlite3`. Essa cópia cobre o banco e pode ser inspecionada com a versão anterior da ADE em um diretório separado. Para incluir os artefatos, faça também um backup completo antes de atualizar.

Versões futuras do esquema devem adicionar uma migração ordenada e manter os passos anteriores. Um banco de versão superior é recusado antes das alterações de esquema. Falhas de cópia ou restauração preservam o estado original. Uma interrupção forçada pode deixar uma pasta temporária `.ade-backup-*` no diretório pai do destino.
