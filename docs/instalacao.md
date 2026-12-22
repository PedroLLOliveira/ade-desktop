# Instalar a ADE Desktop por download direto

Baixe o instalador da sua plataforma e o arquivo `SHA256SUMS` da mesma versão, na página oficial da ADE. Guarde os nomes e os hashes dos arquivos que efetivamente instalou. A distribuição inicial por download direto usa os artefatos da página de versões. As notas de cada versão informam quais pacotes foram assinados e quais plataformas passaram na homologação. [Versões da ADE Desktop](https://github.com/PedroLLOliveira/ade-desktop/releases)

Para versões publicadas com atestação GitHub, [verifique a procedência assinada de `SHA256SUMS`](assinatura-distribuicao.md) antes de comparar o hash do instalador. Essa prova identifica o workflow e o commit da distribuição. Consulte as notas para saber se há assinatura nativa ou notarização.

| Plataforma | Instalador e CLI |
| --- | --- |
| Linux x86-64 | Abra o DEB com o gerenciador de pacotes ou execute `sudo apt install ./<arquivo>.deb` com o nome baixado. Abra **ADE** no menu. A CLI fica em `/usr/bin/ade`. |
| Windows x64 | Abra o instalador NSIS `*-setup.exe` e inicie a ADE pelo menu Iniciar. A CLI `bin\ade.exe` fica na pasta de instalação. A homologação registra a versão do WebView2 Runtime. |
| macOS ARM64 | Abra o DMG e copie a ADE para **Aplicativos**. O bundle inclui a CLI em `ADE.app/Contents/Resources/bin/ade`. Confira a arquitetura antes de baixar. |

Use `sha256sum <arquivo>` no Linux, `shasum -a 256 <arquivo>` no macOS ou `Get-FileHash -Algorithm SHA256 <arquivo>` no PowerShell, substituindo `<arquivo>` pelo caminho real. Compare o resultado com a linha do mesmo pacote em `SHA256SUMS`. Se houver divergência ou o sistema bloquear a abertura do pacote, registre o nome do arquivo, a versão e o aviso antes de tentar novamente.

O SHA-256 confere a integridade do download. A v0.6.0-rc.1 tem instaladores sem assinatura de distribuição e DMG sem notarização; a conferência do hash não substitui essas verificações de procedência. Baixe pelo repositório oficial e confira as limitações nas notas da versão. Não desative a proteção do sistema para abrir um pacote bloqueado.

Para usar o Órbita, tenha Git e Node disponíveis no ambiente local. Uma pessoa que só vai instalar e usar a ADE pode começar pelo instalador. Quem for compilar a ADE deve conferir as dependências de desenvolvimento em [Compilar a partir do código-fonte](../README.md#compilar-a-partir-do-código-fonte). Nos projetos reais, instale também as ferramentas exigidas pelos perfis e adaptadores que você selecionar.

## Primeiro uso

1. Na tela inicial, escolha **Experimentar o ADE sem chave**. Numa primeira abertura, a ADE registra os agentes, os perfis e o fluxo local. Prossiga pelo [roteiro do Órbita](../examples/orbita/README.md).
2. Abra **Fluxos → Fluxos salvos → Canteiro de Obras · Órbita** e confira as etapas em **Ver plano**. Ao iniciar, a ADE pede confiança para executar processos. O Pedreiro trabalha numa cópia isolada.
3. Revise as transferências e autorize `node --test` a cada solicitação do roteiro. Em **Revisar entrega**, confira o diff e a verificação antes de aplicar.
4. Feche e reabra a ADE para conferir o histórico. Projetos Órbita abertos em versões anteriores conservam suas configurações. O roteiro mostra como importar o exemplo se for preciso.

## Escolher uma atualização

Na versão em desenvolvimento, abra **Versão e atualizações** na barra inferior. Na tela inicial o botão exibe a versão instalada. Com um projeto aberto ele mostra o ícone de download. A CLI aceita `ade --version` e `ade -V` mesmo com a pasta de dados indisponível. Nas versões anteriores, confira o campo `version` de `ade bootstrap` e use a página de [versões oficiais](https://github.com/PedroLLOliveira/ade-desktop/releases).

1. Escolha **Estável** para consultar a publicação estável atual. **Incluir pré-lançamentos** compara as últimas 30 publicações e inclui versões de teste. A ADE compara as versões e oferece apenas uma mais recente para a plataforma instalada. A seleção fica salva nesta janela entre aberturas.
2. Use **Consultar versões** quando quiser. A consulta usa a API pública do GitHub e não envia conteúdo do projeto ou chaves. Confira o nome do arquivo, o tamanho, a versão e as notas. Em **Conferência de integridade**, compare a revisão e o SHA-256 com a publicação. Para sair sem baixar, use **Adiar**.
3. **Escolher pasta e baixar** pede uma pasta de destino. A ADE repete a consulta, confere se a publicação continua igual à revisada e cruza a tag, o commit, a plataforma e os hashes do GitHub, de `distribution.json` e de `SHA256SUMS`. O arquivo final só aparece após conferir tamanho e SHA-256. Arquivos existentes são preservados. Se houver mudança de versão ou falha, consulte novamente e escolha uma pasta com espaço disponível e permissão de escrita.
4. O aplicativo não executa o instalador. Verifique as limitações de assinatura nas notas antes de decidir instalar. Esse mecanismo exige os manifestos da série 0.6 e não verifica assinaturas nativas ou notarização.

Em uma instalação gerenciada, escolha **Gerenciado pela organização**. Essa opção mantém a consulta e a instalação a cargo do gerenciador de pacotes ou da equipe responsável.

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

O DEB x86-64 publicado da v0.5.0 teve o SHA-256 conferido e foi extraído em uma pasta descartável. A CLI e a janela extraídas passaram no roteiro do Órbita em Linux com um perfil descartável e Xvfb. A evidência cobre o pacote publicado da v0.5.0. A matriz de instalação, atualização e remoção do candidato à v1 será registrada na #29. [Roteiro do Órbita](../tests/tutorial_window.py) · [Aceitação da v1](https://github.com/PedroLLOliveira/ade-desktop/issues/29)
