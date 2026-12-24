# Instalar a ADE Desktop por download direto

Baixe o instalador da sua plataforma e o arquivo `SHA256SUMS` da mesma versão, na página oficial da ADE. Guarde os nomes e os hashes dos arquivos que efetivamente instalou. A distribuição inicial por download direto usa os artefatos da página de versões. As notas de cada versão informam quais pacotes foram assinados e quais plataformas passaram na homologação. [Versões da ADE Desktop](https://github.com/PedroLLOliveira/ade-desktop/releases)

Para versões publicadas com atestação GitHub, [verifique a procedência assinada de `SHA256SUMS`](assinatura-distribuicao.md) antes de comparar o hash do instalador. Essa prova identifica o workflow e o commit da distribuição. Consulte as notas para saber se há assinatura nativa ou notarização.

| Plataforma | Instalador e CLI |
| --- | --- |
| Linux x86-64 | Abra o DEB com o gerenciador de pacotes ou execute `sudo apt install ./<arquivo>.deb` com o nome baixado. Abra **ADE** no menu. A CLI fica em `/usr/bin/ade`. |
| Windows x64 | Abra o instalador NSIS `*-setup.exe` e inicie a ADE pelo menu Iniciar. A CLI `bin\ade.exe` fica na pasta de instalação. A homologação registra a versão do WebView2 Runtime. |
| macOS ARM64 | Abra o DMG e copie a ADE para **Aplicativos**. O bundle inclui a CLI em `ADE.app/Contents/Resources/bin/ade`. Confira a arquitetura antes de baixar. |

Use `sha256sum <arquivo>` no Linux, `shasum -a 256 <arquivo>` no macOS ou `Get-FileHash -Algorithm SHA256 <arquivo>` no PowerShell, substituindo `<arquivo>` pelo caminho real. Compare o resultado com a linha do mesmo pacote em `SHA256SUMS`. Se houver divergência ou o sistema bloquear a abertura do pacote, registre o nome do arquivo, a versão e o aviso antes de tentar novamente.

O SHA-256 confere a integridade do download. A v1.0.0-rc.1 tem instaladores sem assinatura de distribuição e DMG sem notarização. O hash não comprova a identidade do publicador. Baixe pelo repositório oficial e confira as limitações nas notas da versão. Não desative a proteção do sistema para abrir um pacote bloqueado.

Para usar o Órbita, tenha Git e Node disponíveis no ambiente local. Uma pessoa que só vai instalar e usar a ADE pode começar pelo instalador. Quem for compilar a ADE deve conferir as dependências de desenvolvimento em [Compilar a partir do código-fonte](../README.md#compilar-a-partir-do-código-fonte). Nos projetos reais, instale também as ferramentas exigidas pelos perfis e adaptadores que você selecionar.

## Conferir a origem do instalador

Na [pré-release v1.0.0-rc.1](https://github.com/PedroLLOliveira/ade-desktop/releases/tag/v1.0.0-rc.1), a verificação disponível é o SHA-256. O projeto não publicou atestação de origem, assinatura de distribuição ou notarização para esse candidato. Se a sua organização exige assinatura, aguarde um pacote assinado.

- **Linux** · Confira o DEB com `sha256sum -c SHA256SUMS --ignore-missing` no diretório do download. Verifique se a linha do DEB aparece com sucesso. O download direto não usa o índice assinado de um repositório APT.
- **Windows** · No PowerShell, execute `Get-AuthenticodeSignature .\ADE_1.0.0-rc.1_x64-setup.exe`. Para uma versão assinada, confira o estado `Valid` e a identidade do publicador antes de executar.
- **macOS** · Para conferir a política de abertura, use `spctl --assess --type execute --verbose /Applications/ADE.app`. Confira o responsável pela assinatura com `codesign -dv --verbose=4 /Applications/ADE.app`. Em caso de recusa, mantenha a proteção do sistema.

## Primeiro uso

1. Na tela inicial, escolha **Experimentar o ADE sem chave**. Numa primeira abertura, a ADE registra os agentes, os perfis e o fluxo local. Prossiga pelo [roteiro do Órbita](../examples/orbita/README.md).
   Autorize apenas projetos conhecidos. A confiança permite executar processos locais. A cópia isolada mantém a proposta separada dos arquivos originais até a aprovação do diff. Antes de transferir uma tarefa, confira o destino e os itens selecionados na prévia. Retire dados privados da seleção.
2. Abra **Fluxos → Fluxos salvos → Canteiro de Obras · Órbita** e confira as etapas em **Ver plano**. Ao iniciar, a ADE pede confiança para executar processos. O Pedreiro trabalha numa cópia isolada.
3. Revise as transferências e autorize `node --test` a cada solicitação do roteiro. Em **Revisar entrega**, confira o diff e a verificação antes de aplicar.
4. Feche e reabra a ADE para conferir o histórico. Projetos Órbita abertos em versões anteriores conservam suas configurações. O roteiro mostra como importar o exemplo se for preciso.

## Escolher uma atualização

Na v1.0.0-rc.1, abra **Versão e atualizações** na barra inferior. Na tela inicial o botão exibe a versão instalada. Com um projeto aberto ele mostra o ícone de download. A CLI aceita `ade --version` e `ade -V` mesmo com a pasta de dados indisponível. Nas versões anteriores, confira o campo `version` de `ade bootstrap` e use a página de [versões oficiais](https://github.com/PedroLLOliveira/ade-desktop/releases).

1. Escolha **Estável** para consultar a publicação estável atual. **Incluir pré-lançamentos** compara as últimas 30 publicações e inclui versões de teste. A ADE compara as versões e oferece apenas uma mais recente para a plataforma instalada. A seleção fica salva nesta janela entre aberturas.
2. Use **Consultar versões** quando quiser. A consulta usa a API pública do GitHub e não envia conteúdo do projeto ou chaves. Confira o nome do arquivo, o tamanho, a versão e as notas. Em **Conferência de integridade**, compare a revisão e o SHA-256 com a publicação. Para sair sem baixar, use **Adiar**.
3. **Escolher pasta e baixar** pede uma pasta de destino. A ADE repete a consulta, confere se a publicação continua igual à revisada e cruza a tag, o commit, a plataforma e os hashes do GitHub, de `distribution.json` e de `SHA256SUMS`. O arquivo final só aparece após conferir tamanho e SHA-256. Arquivos existentes são preservados. Se houver mudança de versão ou falha, consulte novamente e escolha uma pasta com espaço disponível e permissão de escrita.
4. O aplicativo não executa o instalador. Verifique as limitações de assinatura nas notas antes de decidir instalar. Esse mecanismo exige os manifestos da série 0.6 e não verifica assinaturas nativas ou notarização.

Em uma instalação gerenciada, escolha **Gerenciado pela organização**. Essa opção mantém a consulta e a instalação a cargo do gerenciador de pacotes ou da equipe responsável.

Para recuperar uma instalação, marque **Buscar instalador de uma versão anterior** e clique em **Consultar versão anterior**. A ADE procura nas últimas 30 publicações pelo instalador anterior mais recente do canal escolhido para a plataforma atual, com manifesto e lista de hashes. Revise as notas e baixe o pacote. Depois, siga o procedimento de recuperação abaixo com uma cópia do perfil anterior à atualização. Para pacotes antigos sem os manifestos, use a publicação oficial correspondente e confira os hashes publicados.

## Atualizar e remover

Feche a ADE antes de instalar outra versão. Guarde uma cópia dos seus projetos e siga o procedimento de backup descrito nas notas da versão instalada antes de trocar de versão. Use o novo DEB ou NSIS para atualizar pelo respectivo instalador. No macOS, copie o novo bundle de acordo com a instrução da versão. Reabra o mesmo workspace e confira o histórico e os arquivos antes de remover qualquer backup.

O canal atual é a instalação manual: confira a versão e as notas antes de baixar e escolha quando fazer a troca. Se o download parar, faltar espaço ou o hash divergir, mantenha a instalação anterior e baixe novamente o arquivo completo antes de instalar. Instalações geridas por uma organização devem seguir seu gerenciador de pacotes.

Antes de atualizar da série 0.4, obtenha a pasta de dados no campo `home` de `ade bootstrap` usando a CLI antiga. No Windows e no macOS, execute a CLI pelo caminho indicado na tabela. A saída pode conter caminhos privados; não a publique. Feche as janelas e CLIs e copie a pasta inteira para um local privado, incluindo eventuais arquivos SQLite auxiliares. Essas versões ainda não têm `ade backup`. Preserve também as pastas dos projetos.

Nas versões que oferecem backup, use o [procedimento de backup e restauração](backup.md). Para experimentar o candidato sem migrar o estado principal, configure `ADE_HOME` como uma pasta nova ao iniciar a janela ou a CLI:

```sh
# Linux: escolha um caminho novo; não use a pasta do backup.
ADE_HOME="$HOME/ade-teste-candidato" /usr/bin/ade-desktop
```

```powershell
# Windows: use o caminho real da instalação da ADE.
$env:ADE_HOME = Join-Path $env:LOCALAPPDATA 'ade-teste-candidato'
& 'C:\caminho\da\ADE\ade-desktop.exe'
Remove-Item Env:ADE_HOME
```

```sh
# macOS: abra o executável diretamente para transmitir ADE_HOME.
ADE_HOME="$HOME/ade-teste-candidato" /Applications/ADE.app/Contents/MacOS/ade-desktop
```

Após atualizar, confira a versão da janela e da CLI, abra o mesmo workspace e verifique histórico, layout e arquivos editados. Inspecione tentativas interrompidas antes de retomá-las. Se precisar voltar, feche o candidato, reinstale o pacote anterior e use uma cópia do perfil guardado antes da migração. Mantenha o perfil migrado separado: abrir seu banco com uma versão antiga não é o procedimento de recuperação.

Para desinstalar, remova o pacote `ade` pelo gerenciador de pacotes no Linux, use **Aplicativos instalados** no Windows ou remova o app de **Aplicativos** no macOS. Antes de qualquer remoção de dados locais, preserve o histórico e os artefatos que deseja conservar. Os projetos ficam nas pastas que você abriu e devem continuar acessíveis depois de retirar somente o aplicativo.

## Diagnóstico

Compare a versão na janela com a versão retornada por `ade --version` ou, em versões anteriores, `ade bootstrap`. Em **Configurações**, confira a seção de ferramentas detectadas e verifique se o runtime, o LSP ou o depurador corresponde ao ambiente selecionado. Se uma tentativa foi interrompida, inspecione o histórico e o estado do processo ou destino antes de repetir a ação.

| Sintoma | Próximo passo |
| --- | --- |
| `ade` não encontrado | Execute a CLI pelo caminho da tabela; no Linux, confira se o pacote `ade` está instalado. |
| Ferramenta ausente ou incompatível | Confira o comando, a versão e o ambiente do perfil em Configurações. Para SSH, WSL ou contêiner, a ferramenta precisa existir no ambiente selecionado. |
| Banco de versão superior | Volte ao aplicativo compatível ou recupere a cópia anterior à migração em outra pasta. Preserve o banco recusado. |
| Restauração recusada | Use um destino novo e confira se o backup está completo e sem alterações. Preserve a origem e o estado atual. |

Para relatar um problema, use o modelo **Relatar um problema** e informe versão, sistema, arquitetura, nome do instalador, passos e resultado observado. Revise a prévia em **Execuções → Exportar** e remova dados privados antes de anexar. [Revisão do relato de suporte](relatos-de-suporte.md) · [Roteiro de homologação nativa](homologacao-nativa.md)

## Evidência disponível

A [publicação da v1.0.0-rc.1](https://github.com/PedroLLOliveira/ade-desktop/actions/runs/51318391773) validou os pacotes Linux x64, Windows x64 e macOS ARM64 no commit `e7ed290cfc4413cb302e5b0f049d0693dc6f1ddc`. No Linux, extraímos o DEB com SHA-256 `ca1d5a7251c41101c3e6655485ccec7d9140c7158ffe96e9536238b784d78e6a` e executamos o [roteiro do Órbita](../tests/tutorial_window.py) em perfil temporário com WebKitGTK, Xvfb e Node 18.19.1. As oito etapas passaram, inclusive retomada, revisão e recuperação sem Node. As verificações interativas de Windows e macOS seguem no [roteiro nativo](homologacao-nativa.md).
