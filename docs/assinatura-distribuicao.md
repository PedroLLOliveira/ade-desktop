# Procedência assinada da distribuição

As próximas execuções de **Publicar ADE Desktop** atestam `SHA256SUMS` usando a identidade OIDC do workflow no GitHub Actions e Sigstore. O arquivo contém os hashes do DEB, NSIS, DMG, SDK, fontes e `distribution.json`. A verificação da atestação, seguida da conferência dos hashes, vincula esses bytes ao commit da publicação. A atestação é guardada na API do GitHub; não acrescenta arquivos aos ativos da release. Versões anteriores não recebem essa prova retroativamente.

O job de publicação recebe `id-token: write` e `attestations: write`. Os jobs de PR e compilação continuam sem essas permissões. A emissão usa credenciais temporárias, sem chave de assinatura de longa duração no repositório ou nos secrets. A identidade aceita é `PedroLLOliveira/ade-desktop/.github/workflows/release.yml` executada na `main`, em runner hospedado pelo GitHub, com o commit esperado. A publicação verifica a cópia baixada antes de remover o estado de rascunho. Uma falha de rede, prova ausente, identidade divergente ou GitHub CLI incompatível interrompe essa etapa.

Esta prova cobre a montagem da distribuição após os builds e testes. Não declara conformidade com um nível SLSA nem substitui Authenticode, Developer ID, notarização Apple ou homologação da instalação em máquina limpa. As issues #25 e #26 permanecem abertas para esses requisitos e para a definição das identidades nativas pelo responsável pela distribuição.

## Conferir um download

Use uma versão atual do [GitHub CLI com `gh attestation verify`](https://cli.github.com/manual/gh_attestation_verify), autenticada para leitura do repositório, e uma cópia confiável do código da ADE. Confirme a tag e o commit na página oficial da versão. Baixe todos os ativos para `downloads` e substitua os dois valores abaixo pelos da publicação:

```sh
python3 scripts/assemble-release.py verify --tag vX.Y.Z --commit COMMIT_COMPLETO --output downloads --provenance
```

O comando verifica a atestação de `SHA256SUMS`, a tag local, os hashes de todos os ativos, o manifesto e a correspondência das fontes com a árvore Git. Uma cópia do instalador alterada falha mesmo que a prova de `SHA256SUMS` permaneça válida. Alterar os hashes também exige uma nova prova da identidade autorizada. No Windows, use `python` em lugar de `python3`.

Para conferir apenas a procedência dos hashes antes de instalar um pacote específico:

```sh
gh attestation verify downloads/SHA256SUMS --repo PedroLLOliveira/ade-desktop --signer-workflow PedroLLOliveira/ade-desktop/.github/workflows/release.yml --source-ref refs/heads/main --source-digest COMMIT_COMPLETO --deny-self-hosted-runners
```

Depois compare o hash do pacote com a linha correspondente em `SHA256SUMS`, conforme o [guia de instalação](instalacao.md). Atestar o arquivo de hashes sozinho não confere os bytes do instalador.

Em **Validar pacotes publicados**, a opção `provenance` fica ativada por padrão para execuções manuais. Desative apenas para uma versão histórica que não possui prova. As PRs desse workflow continuam testando o candidato histórico v0.6.0-rc.1 sem atestação; são testes de compatibilidade, não uma aprovação de procedência. O comando sem `--provenance` também permanece disponível para reproduzir a conferência histórica de integridade. A publicação nova sempre exige a prova.

## Identidade, incidente e requisitos nativos

A manutenção do repositório controla a identidade de publicação: alterações na `main`, no workflow ou nas permissões afetam essa confiança. O responsável deve revisar e proteger esses acessos. Não há chave estática OIDC para rotacionar; os certificados são temporários. Em um incidente, interrompa o workflow, retire a publicação afetada de circulação e divulgue os commits e hashes comprometidos antes de publicar um candidato corrigido. Uma atestação histórica pode continuar verificável mesmo após excluir a release: validade da assinatura não é uma lista de versões recomendadas ou revogadas.

Para concluir as issues de assinatura nativa, o responsável ainda precisa definir a identidade e a guarda, rotação e revogação dos certificados; assinar os executáveis auxiliares e instaladores Windows; assinar app, CLI e DMG com Developer ID e obter/staple o comprovante de notarização; gerar os hashes após essas operações; e registrar as verificações e instalações limpas nas plataformas correspondentes. Reuse a integração de [assinatura Windows do Tauri](https://v2.tauri.app/distribute/sign/windows/) e de [assinatura e notarização macOS](https://v2.tauri.app/distribute/sign/macos/). Os pacotes atuais continuam sujeitos aos avisos do sistema por ausência dessas assinaturas nativas.
