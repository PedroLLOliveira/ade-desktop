# Procedência da distribuição

O processo padrão gera `SHA256SUMS` e `distribution.json`. O arquivo de hashes cobre DEB, NSIS, DMG, SDK, ZIP de fontes e manifesto. Antes de publicar, o workflow baixa os ativos do rascunho, compara `SHA256SUMS` com o SHA-256 calculado na montagem e confere cada ativo, o commit da tag e os arquivos de fontes. Quem baixa uma cópia pode conferir a integridade dos pacotes. A autenticação da origem dos hashes exige uma prova adicional.

## Atestação opcional

Em **Publicar ADE Desktop**, `provenance` fica desativada por padrão. Quando a manutenção seleciona a opção, o job isolado `attest` usa o digest de `SHA256SUMS` calculado pela montagem. É o único job com permissões `id-token: write` e `attestations: write`. A [atestação do GitHub Actions](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations) usa identidade temporária e fica disponível pela API do GitHub. A lista de ativos da release é a mesma com e sem atestação.

Com a opção selecionada, a publicação exige a prova da identidade `PedroLLOliveira/ade-desktop/.github/workflows/release.yml`, executada na `main` em runner hospedado pelo GitHub, com o commit esperado. Se a emissão ou a verificação falhar, o pacote permanece como rascunho. A opção é independente das assinaturas dos executáveis e da notarização. Consulte as notas da versão para saber quais provas estão disponíveis.

## Conferir uma versão

Use uma cópia confiável do código da ADE e confirme a tag e o commit no repositório oficial. Baixe os sete ativos para uma pasta vazia. Substitua a tag, o commit e o diretório nos comandos.

```sh
python3 scripts/assemble-release.py verify --tag vX.Y.Z --commit COMMIT_COMPLETO --output downloads
```

O comando confere também o SDK e os arquivos do ZIP contra a tag local. No Windows use `python`. Para versões com atestação, acrescente `--provenance` ao comando e use o [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify) autenticado para leitura. Essa opção interrompe a conferência se a CLI não estiver disponível ou se faltar a prova exigida.

Para baixar um pacote específico de uma versão atestada, confira a origem de `SHA256SUMS` e depois compare os bytes do instalador com a linha correspondente, conforme o [guia de instalação](instalacao.md).

```sh
gh attestation verify downloads/SHA256SUMS --repo PedroLLOliveira/ade-desktop --signer-workflow PedroLLOliveira/ade-desktop/.github/workflows/release.yml --source-ref refs/heads/main --source-digest COMMIT_COMPLETO --deny-self-hosted-runners
```

No workflow **Validar pacotes publicados**, selecione `provenance` para exigir a prova ao verificar uma versão atestada. A verificação de compatibilidade com a v0.6.0-rc.1 usa apenas a integridade e o vínculo com a tag.

## Identidade e recuperação

O acesso à `main`, aos workflows e às permissões do repositório controla a publicação. Em um incidente, suspenda a publicação e identifique os commits e hashes afetados. Oriente quem usa o produto a voltar para uma versão conhecida antes de iniciar a correção. A prova de uma versão antiga pode continuar verificável mesmo após a retirada da release.

As questões [#25](https://github.com/PedroLLOliveira/ade-desktop/issues/25) e [#26](https://github.com/PedroLLOliveira/ade-desktop/issues/26) acompanham as assinaturas nativas e respectivas verificações. Para uma distribuição com certificados será preciso definir responsáveis pela guarda, rotação e revogação. O Tauri documenta a [assinatura no Windows](https://v2.tauri.app/distribute/sign/windows/) e o uso de [Developer ID e notarização no macOS](https://v2.tauri.app/distribute/sign/macos/). As verificações devem incluir a CLI e os executáveis auxiliares. A montagem deve calcular os hashes depois de todas as operações de assinatura e validar a instalação em perfis limpos.
