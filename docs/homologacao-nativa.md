# Homologação nativa da ADE Desktop

Baixe o NSIS x64 e o DMG ARM64 dos artefatos de **Build ADE Desktop** da revisão em teste. Use um perfil limpo e um projeto sintético cujo caminho contenha espaços e acentos. Registre versão da ADE, commit, SHA-256 do instalador, sistema, arquitetura e resultado de cada etapa. Para reproduzir a geração localmente, execute `npm ci` e `npm run package:native` na plataforma correspondente.

Nos PRs, o job Windows instala silenciosamente o NSIS da v0.4.2, atualiza para o pacote candidato, exercita a CLI instalada e inicializa a aplicação. Depois desinstala e confere a preservação do projeto de teste. O job macOS ARM64 monta o DMG, copia o bundle e verifica a inicialização e a CLI incluída. Consulte os relatórios `validation-*` da revisão. Registre os resultados interativos abaixo em uma sessão gráfica.

## Fluxo comum na janela

1. Crie um projeto descartável com o arquivo `teste.txt`. Abra a pasta na ADE, autorize a execução de processos e digite e salve `Órbita · Edição`. No terminal da ADE, leia o arquivo com `Get-Content -Encoding UTF8 teste.txt` no Windows ou `cat teste.txt` no macOS.
2. Em **Configurações**, adicione um adaptador de tarefa do tipo CLI. Informe o executável e cada argumento em linhas separadas. No Windows, use `cmd.exe`, `/d`, `/c` e `echo feito>somente.txt`. No macOS, use `/bin/sh`, `-c` e `cat >/dev/null; echo feito > somente.txt`. Rode uma tarefa sintética com esse adaptador em **Cópia isolada**.
3. Confira no diff que apenas `somente.txt` foi criado e que ainda está ausente na pasta original. Verifique o resultado com `cmd.exe /d /c type somente.txt` no Windows ou `cat somente.txt` no macOS. Aplique o diff e confirme que o conteúdo passou a existir no projeto original.
4. Feche a ADE, abra novamente o mesmo projeto e confira o histórico da tarefa, o diff aplicado e a verificação registrada.

## Windows x64 · #1

1. Registre a edição e build do Windows, a versão do WebView2 Runtime e a disponibilidade do Git. Em um perfil limpo, instale pelo NSIS e abra pelo menu Iniciar. Confira a CLI incluída em `bin\ade.exe` com `bootstrap`.
2. Execute o fluxo comum e registre a escala de tela usada. Repita a abertura da janela e a navegação básica em 100% e em uma escala maior disponível.
3. Para validar atualização, instale a v0.4.2 em um perfil descartável, gere histórico com o fluxo comum e instale o candidato por cima. Confira o histórico e o conteúdo original antes de desinstalar pelo Windows. Após desinstalar, confirme a remoção da instalação e do atalho e verifique que os arquivos do projeto continuam legíveis.

## macOS · #2

1. Registre a versão e arquitetura por máquina. A matriz atual gera macOS ARM64. Marque outras arquiteturas como pendentes enquanto faltarem um pacote correspondente e a execução nativa.
2. Abra o DMG pelo Finder, copie o app para **Aplicativos** e inicie pelo Finder. Confira a CLI em `ADE.app/Contents/Resources/bin/ade` com `bootstrap`.
3. Execute o fluxo comum, incluindo abertura e salvamento com ⌘, digitação de um acento por composição, acesso a uma pasta de teste sujeita à permissão do macOS e revisão do status de um repositório Git descartável antes e depois de aplicar o diff.

## Windows ↔ WSL · #3

Use a instalação Windows validada na #1 e uma distribuição dedicada. Liste as distribuições e versões com `wsl.exe --list --verbose`. Instale nela o auxiliar Linux `ade` da mesma revisão, com arquitetura compatível. No PowerShell do Windows, aponte `ADE_BIN` para a CLI instalada e execute o teste abaixo. Ele para somente a distribuição informada e a chamada seguinte ao auxiliar a inicia novamente.

```powershell
$env:ADE_BIN = 'C:\caminho\da\instalação\bin\ade.exe'
python -u tests/wsl_native.py --distribution ADE-Teste --helper /usr/local/bin/ade --allow-terminate
```

O roteiro usa uma pasta Linux temporária com espaços e acentos. Exercita o auxiliar, leitura, escrita versionada, alteração externa, busca, execução, terminal, cancelamento e reconexão ao mesmo destino, além de conferir a cópia local. O cancelamento é verificado pelo estado registrado na ADE. Em uma sessão gráfica, verifique também se o comando de teste foi encerrado na distribuição.

Na janela, adicione um ambiente **WSL** com a distribuição, o caminho absoluto de outro projeto Linux descartável com espaços e acentos e o caminho do auxiliar. Selecione-o na barra inferior e conecte-se em **Arquivos do ambiente**. Faça uma edição, altere a mesma versão por fora da ADE e confirme que o próximo salvamento apresenta o conflito. Execute um comando no terminal remoto e cancele uma tarefa longa sobre o checkout dedicado. Pare a distribuição com `wsl.exe --terminate ADE-Teste`, use **Reconectar ambiente**, confira os dados no mesmo destino e compare com a pasta local.

## Evidência para o handoff

| Plataforma | Evidência a registrar |
| --- | --- |
| Windows x64 | Build do Windows, WebView2, escala, instalação limpa, upgrade, desinstalação, projeto preservado e fluxo da janela |
| macOS | Versão e arquitetura, DMG, abertura pelo Finder, CLI, atalhos e composição, Git, permissão de pasta e histórico reaberto |
| Windows ↔ WSL | Versão e nome sintético da distribuição, resultado do roteiro, cancelamento, reconexão e projeto local preservado |

Para cada caso, registre **passou**, **falhou** ou **pendente**, a revisão testada e um relato curto para reproduzir falhas. Anexe apenas evidências com projetos sintéticos e remova nomes de usuário, caminhos pessoais e credenciais.
