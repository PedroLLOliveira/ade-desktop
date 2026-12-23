# Homologação nativa da ADE Desktop

Baixe o DEB x64, o NSIS x64 ou o DMG ARM64 na página da pré-release. Antes da publicação, use os instaladores dos artefatos de **Build ADE Desktop** da PR do candidato. Use um perfil limpo e um projeto sintético cujo caminho contenha espaços e acentos. Registre versão da ADE, commit, SHA-256 do instalador, sistema, arquitetura e resultado de cada etapa. Para reproduzir a geração localmente, execute `npm ci` e `npm run package:native` na plataforma correspondente.

Nos PRs, o job Windows instala silenciosamente o NSIS da v0.4.3, atualiza para o pacote candidato, exercita a CLI instalada e inicializa a aplicação. Depois desinstala e confere a preservação do projeto de teste. O job macOS ARM64 monta o DMG, copia o bundle e verifica a inicialização e a CLI incluída. Consulte os relatórios `validation-*` da revisão. Registre os resultados interativos abaixo em uma sessão gráfica.

A validação nativa também executa `tests/upgrade.py` com a CLI candidata: migração de esquema, backup, restauração, rejeição de cópia incompleta ou alterada e preservação de um destino existente. Em sistemas POSIX, simula limite de escrita durante a migração e o backup. Quando há instalador candidato, baixa o pacote da v0.4.3 da mesma plataforma, confere seu hash fixado no workflow e usa a CLI antiga para criar 152 tentativas, layout e uma edição. Confere a migração para o candidato e a abertura de uma cópia do perfil anterior com a CLI antiga. No Linux e macOS, isso testa os dados com binários extraídos; a troca pelo gerenciador de pacotes ou Finder continua exigindo homologação própria. Os campos `backup_restore` e `legacy_migration` do relatório registram os resultados; configurar o job não equivale a ter um resultado aprovado.

Para repetir a prova de dados no Linux, após conferir e extrair o DEB antigo em uma pasta descartável:

```sh
python3 tests/upgrade.py /caminho/extraido/usr/bin/ade /caminho/candidato/ade
```

Sem o primeiro argumento, o roteiro verifica apenas migração sintética e recuperação com a CLI candidata. Todos os perfis são temporários; a prova não instala pacotes no sistema nem altera o perfil pessoal.

## Prova automática da janela

O relatório de cada plataforma registra `checks.window_journey`, motor, versões e dimensões em `window`. O [roteiro comum](../tests/native-journey.js) usa um repositório Git temporário com espaços e acentos. Ele salva uma edição, revisa a confiança e o contexto, autoriza uma tarefa local do Órbita e confere a separação dos arquivos até aprovar o diff. Executa os quatro testes no terminal, reinicia a janela e confere a conversa e o resultado salvo. A CLI verifica que há uma única tentativa e que somente os dois arquivos esperados mudaram. Os eventos de composição e os atalhos são sintéticos.

- **Windows x64** instala a janela, confere o destino do atalho, o binário e a inicialização. O executável separado `native_window` testa o WebView2 com o mesmo código de inicialização e frontend da distribuição, sem habilitar a depuração no produto. O roteiro confere o zoom da interface a 100% e 120% e a versão exposta pelo navegador. O DPI de um monitor real e a interação com o menu ainda precisam de conferência manual.
- **macOS ARM64** abre a cópia do DMG por Launch Services. A CLI confere permissão em pasta somente leitura. Para a automação, o exemplo `native_window` compartilha a inicialização, os comandos e a interface com a aplicação e executa o roteiro em WKWebView com ⌘S. Ele fica fora do DMG. A interação no Finder, o aviso de privacidade e um teclado físico com IME exigem uma sessão interativa. Mac Intel segue sem validação.
- **Linux x64** usa o WebKitWebDriver sobre a janela empacotada. Outra prova usa teclas mortas reais no Xvfb.

Para repetir, defina `ADE_APP` e `ADE_BIN` com os caminhos completos dos executáveis, tenha Git e Node.js 24 no PATH e use `python tests/native_window.py` em um perfil de teste. No Linux, execute sob `xvfb-run -a -s "-screen 0 1600x1000x24"`. No Mac e no Windows, após a construção do instalador, compile também com `cargo build --release --locked -p ade-desktop --features custom-protocol --example native_window`. O workflow executa as mesmas provas com `ADE_TEST_NATIVE_TOOLS=1`.

## Fluxo comum na janela

O [roteiro de teclado e leitor de tela](acessibilidade.md) detalha os testes de foco, composição e zoom no Linux. Registre a tecnologia assistiva e a escala nas demais plataformas.

Inclua a saída revisada de `ade bootstrap` na evidência de instalação.

1. Crie um projeto descartável com o arquivo `teste.txt`. Abra a pasta na ADE, autorize a execução de processos e digite e salve `Órbita · Edição`. No terminal da ADE, leia o arquivo com `Get-Content -Encoding UTF8 teste.txt` no Windows ou `cat teste.txt` no macOS.
2. Em **Configurações**, adicione um adaptador de tarefa do tipo CLI. Informe o executável e cada argumento em linhas separadas. No Windows, use `cmd.exe`, `/d`, `/c` e `echo feito>somente.txt`. No macOS, use `/bin/sh`, `-c` e `cat >/dev/null; echo feito > somente.txt`. Rode uma tarefa sintética com esse adaptador em **Cópia isolada**.
3. Confira no diff que apenas `somente.txt` foi criado e que ainda está ausente na pasta original. Verifique o resultado com `cmd.exe /d /c type somente.txt` no Windows ou `cat somente.txt` no macOS. Aplique o diff e confirme que o conteúdo passou a existir no projeto original.
4. Feche a ADE, abra novamente o mesmo projeto e confira o histórico da tarefa, o diff aplicado e a verificação registrada.

## Windows x64 · #1

1. Registre a edição e build do Windows, a versão do WebView2 Runtime e a disponibilidade do Git. Em um perfil limpo, instale pelo NSIS e abra pelo menu Iniciar. Confira a CLI incluída em `bin\ade.exe` com `bootstrap`.
2. Execute o fluxo comum e registre a escala de tela usada. Repita a abertura da janela e a navegação básica em 100% e em uma escala maior disponível.
3. Para validar atualização, instale a v0.4.3 em um perfil descartável, gere histórico com o fluxo comum e instale o candidato por cima. Confira o histórico e o conteúdo original antes de desinstalar pelo Windows. Após desinstalar, confirme a remoção da instalação e do atalho e verifique que os arquivos do projeto continuam legíveis.

## macOS · #2

1. Registre a versão e arquitetura por máquina. A matriz atual gera macOS ARM64. Marque outras arquiteturas como pendentes enquanto faltarem um pacote correspondente e a execução nativa.
2. Abra o DMG pelo Finder, copie o app para **Aplicativos** e inicie pelo Finder. Confira a CLI em `ADE.app/Contents/Resources/bin/ade` com `bootstrap`.
3. Execute o fluxo comum, incluindo abertura e salvamento com ⌘, digitação de um acento por composição, acesso a uma pasta de teste sujeita à permissão do macOS e revisão do status de um repositório Git descartável antes e depois de aplicar o diff.

## Windows ↔ WSL · #3

Para repetir com os pacotes públicos, abra **Actions → Validar pacotes publicados → Run workflow** e informe a tag. O workflow confere os arquivos, hashes e fontes da tag e extrai a CLI Windows do NSIS. Importa uma distribuição Ubuntu Base 24.04.5 amd64 em WSL 1 no [runner Windows Server 2025](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md). A [importação por tar](https://learn.microsoft.com/windows/wsl/use-custom-distro) usa uma distribuição com nome aleatório. A ADE instala o auxiliar extraído do DEB nessa distribuição e compara binários e versões com o manifesto. Ao final, o teste remove apenas a distribuição que criou e salva o resultado em `wsl.json`.

Em uma PR que altera o processo ou o teste, o mesmo roteiro executa a CLI Windows compilada nessa PR com o auxiliar Linux publicado. O relatório separa a revisão e o hash de `windowsCandidate` dos hashes da distribuição. Uma execução manual por tag usa exclusivamente os dois pacotes publicados. A validação da v0.6.0-rc.1 [revelou uma falha de cancelamento](https://github.com/PedroLLOliveira/ade-desktop/actions/runs/50873149082). A saída do `taskkill` podia interromper o protocolo JSON de `ade serve`. O teste também verifica a saída do processo Linux antes de encerrar o WSL.

O [roteiro de preparação](../tests/wsl_candidate.py) fixa os hashes do [Ubuntu Base](https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/) e da biblioteca D-Bus. Ao mudar a imagem, confira os hashes com os índices da distribuição. A prova cobre o transporte da CLI em WSL 1. A janela e o WSL 2 precisam de validações separadas.

Use a instalação Windows validada na #1 e uma distribuição dedicada. Liste as distribuições e versões com `wsl.exe --list --verbose`. Instale nela o auxiliar Linux `ade` da mesma revisão, com arquitetura compatível. No PowerShell do Windows, aponte `ADE_BIN` para a CLI instalada e execute o teste abaixo. Ele para somente a distribuição informada e a chamada seguinte ao auxiliar a inicia novamente.

```powershell
$env:ADE_BIN = 'C:\caminho\da\instalação\bin\ade.exe'
python -u tests/wsl_native.py --distribution ADE-Teste --helper /usr/local/bin/ade --allow-terminate
```

O roteiro usa uma pasta Linux temporária com espaços e acentos. Exercita o auxiliar, leitura, escrita versionada, alteração externa, busca, execução, terminal, cancelamento e reconexão ao mesmo destino, além de conferir a cópia local. O cancelamento é verificado pelo estado registrado na ADE. Em uma sessão gráfica, verifique também se o comando de teste foi encerrado na distribuição.

Na janela, adicione um ambiente **WSL** com a distribuição, o caminho absoluto de outro projeto Linux descartável com espaços e acentos e o caminho do auxiliar. Selecione-o na barra inferior e conecte-se em **Arquivos do ambiente**. Faça uma edição, altere a mesma versão por fora da ADE e confirme que o próximo salvamento apresenta o conflito. Execute um comando no terminal remoto e cancele uma tarefa longa sobre o checkout dedicado. Pare a distribuição com `wsl.exe --terminate ADE-Teste`, use **Reconectar ambiente**, confira os dados no mesmo destino e compare com a pasta local.

## Cofre de credenciais · #8

Execute com a CLI incluída no aplicativo empacotado. Em Linux e macOS, substitua o caminho de exemplo pelo executável instalado (`/usr/bin/ade` para o DEB e `ADE.app/Contents/Resources/bin/ade` para o DMG). No Windows, aponte para `bin\ade.exe` em PowerShell.

```sh
ADE_BIN=/caminho/para/ade python3 -u tests/credentials.py
```

```powershell
$env:ADE_BIN = 'C:\caminho\da\instalação\bin\ade.exe'
python -u tests/credentials.py
```

O teste cria duas chaves sintéticas, um workspace temporário e dois endpoints HTTP de loopback. Verifica a autenticação após reabrir a CLI, a substituição e remoção da chave, a troca de URL usando a mesma referência e a ausência dos valores na configuração, no banco, nos detalhes dos resultados e nos artefatos. O teste também altera o destino em uma segunda instância, que mantém o ID do provedor. Com a tela anterior aberta, a ADE recusa consultar, gravar, testar e apagar credenciais para a nova URL ou referência. A tela limpa a chave digitada ao trocar de destino. O contrato da CLI aceita `expectedUrl` e `expectedCredential` em `credential` e `testProvider` para clientes que mantêm uma configuração em memória.

O CI registra `checks.credentials` no relatório de cada plataforma com o hash da CLI testada. Nos jobs de publicação, a CLI vem do instalador. O macOS usa uma Keychain temporária. No Linux, rode `bash scripts/test-credentials-linux.sh` com `ADE_BIN` e `ADE_APP` apontando para os executáveis do DEB. O roteiro testa CLI e janela em uma sessão isolada do Secret Service e depois repete a consulta, a gravação, o teste de conexão e uma execução com o serviço indisponível. O estado **Cofre indisponível** orienta a desbloquear ou verificar o serviço. **Sem chave** indica que o cofre pôde ser consultado e o destino ainda não tem chave.

Na sessão gráfica de cada plataforma, use chaves descartáveis e um provedor de teste. Em **Configurações → Provedores**, salve a configuração com uma referência inédita e grave a chave. Reinicie a ADE, teste o provedor, troque a chave e depois remova-a. Troque a URL e confira que a ADE solicita a chave daquele destino. Grave o **Arquivo versionável** e revise o relatório de uma tentativa antes de exportar. Confirme que a configuração e o relatório não contêm os valores das chaves sintéticas.

Em um perfil descartável, repita a tentativa com o cofre bloqueado ou o serviço indisponível e confira a orientação de recuperação ao salvar e usar a credencial. O script aceita `--unavailable` quando o cofre está inacessível. Se o sistema abrir um diálogo de desbloqueio, recuse-o para testar a falha, depois desbloqueie o cofre e repita a operação. Registre somente o sistema, o estado do cofre e o resultado, sem os marcadores.

## Evidência para o handoff

| Plataforma | Evidência a registrar |
| --- | --- |
| Windows x64 | Build do Windows, WebView2, escala, instalação limpa, upgrade, desinstalação, projeto preservado e fluxo da janela |
| macOS | Versão e arquitetura, DMG, abertura pelo Finder, CLI, atalhos e composição, Git, permissão de pasta e histórico reaberto |
| Windows ↔ WSL | Versão e nome sintético da distribuição, resultado do roteiro, cancelamento, reconexão e projeto local preservado |
| Cofre de credenciais | Resultado por sistema para gravar, reabrir, trocar, apagar, mudar de URL, recuperar acesso e conferir dados sem chaves |

Para cada caso, registre **passou**, **falhou** ou **pendente**, a revisão testada e um relato curto para reproduzir falhas. Anexe apenas evidências com projetos sintéticos e remova nomes de usuário, caminhos pessoais e credenciais.

## CLIs autenticadas · #9

Use a CLI da ADE incluída no instalador e uma conta de teste com cota autorizada no executor escolhido. Confira os limites da conta antes de rodar. Selecione um executor por vez e aponte `ADE_BIN` para a CLI da ADE. Execute apenas em um perfil de teste, com a configuração autenticada do próprio executor. O roteiro aceita de uma a três tentativas da ADE com conteúdo sintético em um workspace temporário. O executor e o provedor podem fazer suas próprias requisições por tentativa.

```sh
ADE_BIN=/caminho/para/ade python3 -u tests/authenticated_clis.py --runtime codex --authorize-attempts 3 --report .local/validation/codex.json
```

O valor de `--authorize-attempts` também seleciona o roteiro. Com 1, confira a resposta. Com 2, confira também a continuação. Com 3, inclua o cancelamento. Uma resposta ou continuação inválida interrompe o teste. A contagem começa antes de enviar cada pedido à ADE. O relatório inclui a contagem iniciada e o SHA-256 do executável testado. Ao repetir o script, considere o gasto das invocações anteriores e respeite a autorização total da conta.

No PowerShell, defina `$env:ADE_BIN` para o `ade.exe` instalado antes do comando Python. Repita para `claude` e `opencode`. Use `--model` se o teste exigir um modelo específico. Para Claude, `--claude-max-cost` configura o limite por tentativa (US$ 0,10 por padrão). Confirme a cota na conta usada para Codex e OpenCode.

O relatório registra as versões, o estado de autenticação informado pelo operador, os tipos de evento, o status de cancelamento, a continuação e o uso reportado. Valores `null` indicam custo ou tokens desconhecidos. Se houver retomada nativa anunciada, o roteiro confere a continuidade da sessão. Nos outros casos, verifica a prévia de transferência apenas da resposta e testa o resultado na nova tentativa. O JSON registra indicadores da resposta e exclui seu texto, dados de eventos, identificadores de sessão e diagnósticos brutos.

Para testar uma conta que já esteja com acesso expirado, use `--account-state expired --authorize-attempts 1`. Confira localmente se a mensagem informa um problema de autenticação, registre essa classificação no handoff e mantenha o diagnóstico bruto no perfil de teste. Se quiser verificar limite ou cota esgotada, use uma conta de teste já nessa condição. Registre se a falha foi reconhecível e se custo e tokens foram informados. Publique somente os resultados sanitizados.

### Resultado do DEB v1.0.0-rc.1 em Linux x64

A [matriz sanitizada](evidencias/v1.0.0-rc.1/clis.json) cobre duas tentativas autenticadas por CLI no DEB publicado. O Codex 0.179.0 respondeu ao marcador e continuou após a revisão da transferência de apenas a resposta. O Claude Code 2.1.356 com Haiku respondeu e a ADE cancelou uma segunda tarefa após receber o evento de processo. Os campos de custo ou tokens ausentes continuam desconhecidos. A tabela da versão anterior registra a retomada nativa do Claude e o cancelamento do Codex.

Para repetir o recorte do Claude com autorização de duas tentativas, use `--runtime claude --model haiku --authorize-attempts 2 --cancel-after-response`. Para o Codex, use `--runtime codex --authorize-attempts 2`. Preserve os argumentos de relatório e o caminho do binário. O teto do Claude foi US$ 0,10 por tentativa. O teste local `tests/cli_cancellation.py` reproduz cancelamento, erros de cota e ausência de custos sem usar contas.

### Resultado do DEB v0.6.0-rc.1 em Linux x64

O [relatório sanitizado](evidencias/v0.6.0-rc.1/clis.json) identifica o binário de [fd88845](https://github.com/PedroLLOliveira/ade-desktop/releases/tag/v0.6.0-rc.1) pelo SHA-256 do `distribution.json`. As contas de Codex e Claude estavam disponíveis. Cada uma teve autorização para três tentativas com marcadores sintéticos, sem arquivos do projeto ou ferramentas.

| Executor e versão | Resultado da tentativa | Tokens | Custo comunicado em US$ |
| --- | --- | ---: | ---: |
| Codex 0.179.0 | Resposta esperada | 15.997 | Desconhecido |
| Codex 0.179.0 | Nova tentativa com apenas a resposta revisada na prévia | 15.998 | Desconhecido |
| Codex 0.179.0 | Cancelamento solicitado e concluído | Desconhecido | Desconhecido |
| Claude Code 2.1.353 | Limite de uso, tentativa encerrada | 0 | 0 |
| Claude Code 2.1.354 | Haiku após renovação da cota, resposta esperada | 5.712 | 0,0011521 |
| Claude Code 2.1.354 | Haiku retomou a mesma sessão nativa | 6.289 | 0,00134116 |

O teto do Claude foi de US$ 0,10 por tentativa. O adaptador Codex da ADE nessa revisão ofereceu transferência. O cancelamento conectado do Claude ficou fora do saldo de tentativas. Os números são os valores informados pelos executores. O relatório exclui textos, caminhos pessoais, dados de conta e identificadores de sessão.

As oito combinações locais de Claude Code 2.1.346 e OpenCode 1.19.6 passaram em Linux e Docker, com e sem perfil. Servidores de loopback forneceram respostas controladas. No DEB, o cancelamento com ambos os executores locais encerrou também o processo filho e preservou custo e tokens desconhecidos. Essa matriz cobre integrações individuais. A prova conjunta com dois destinos autenticados e uma decisão humana continua na [#45](https://github.com/PedroLLOliveira/ade-desktop/issues/45).

### Reprodução com modelos locais

A alternativa offline usa `python3 tests/codex_local.py` com um servidor Responses local e `npm run prepare:tests` seguido de `npm run test:matrix -- --local` para Claude e OpenCode com respostas controladas.

Após preparar as dependências, rode `python3 tests/cli_cancellation.py` no Linux x64. O teste espera o processo real chegar a um modelo de loopback antes de cancelar. Outro executável simulado confere o limite de tentativas, o diagnóstico de cota, os eventos e a diferença entre zero informado e valor desconhecido. Esses testes não precisam de login.
