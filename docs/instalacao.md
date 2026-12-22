# Instalar a ADE Desktop por download direto

Baixe o instalador da sua plataforma e o arquivo `SHA256SUMS` da mesma versão, na página oficial da ADE. Guarde os nomes e os hashes dos arquivos que efetivamente instalou. A distribuição inicial por download direto usa os artefatos da página de versões. As notas de cada versão informam quais pacotes foram assinados e quais plataformas passaram na homologação. [Versões da ADE Desktop](https://github.com/PedroLLOliveira/ade-desktop/releases)

Para versões publicadas com atestação GitHub, [verifique a procedência assinada de `SHA256SUMS`](assinatura-distribuicao.md) antes de comparar o hash do instalador. Essa prova identifica o workflow e o commit da distribuição; as assinaturas nativas e a notarização continuam indicadas separadamente nas notas.

| Plataforma | Instalador e CLI |
| --- | --- |
| Linux x86-64 | Abra o DEB com o gerenciador de pacotes ou execute `sudo apt install ./<arquivo>.deb` com o nome baixado. Abra **ADE** no menu. A CLI fica em `/usr/bin/ade`. |
| Windows x64 | Abra o instalador NSIS `*-setup.exe` e inicie a ADE pelo menu Iniciar. A CLI `bin\ade.exe` fica na pasta de instalação. A homologação registra a versão do WebView2 Runtime. |
| macOS ARM64 | Abra o DMG e copie a ADE para **Aplicativos**. O bundle inclui a CLI em `ADE.app/Contents/Resources/bin/ade`. Confira a arquitetura antes de baixar. |

Use `sha256sum <arquivo>` no Linux, `shasum -a 256 <arquivo>` no macOS ou `Get-FileHash -Algorithm SHA256 <arquivo>` no PowerShell, substituindo `<arquivo>` pelo caminho real. Compare o resultado com a linha do mesmo pacote em `SHA256SUMS`. Se houver divergência ou o sistema bloquear a abertura do pacote, registre o nome do arquivo, a versão e o aviso antes de tentar novamente.

Para usar o Órbita, tenha Git e Node disponíveis no ambiente local. Uma pessoa que só vai instalar e usar a ADE pode começar pelo instalador. Quem for compilar a ADE deve conferir as dependências de desenvolvimento em [Compilar a partir do código-fonte](../README.md#compilar-a-partir-do-código-fonte). Nos projetos reais, instale também as ferramentas exigidas pelos perfis e adaptadores que você selecionar.

## Primeiro uso

1. Na tela inicial, escolha **Experimentar o ADE sem chave**. Numa primeira abertura, a ADE registra os agentes, os perfis e o fluxo local. Prossiga pelo [roteiro do Órbita](../examples/orbita/README.md).
2. Abra **Fluxos → Fluxos salvos → Canteiro de Obras · Órbita** e confira as etapas em **Ver plano**. Ao iniciar, a ADE pede confiança para executar processos. O Pedreiro trabalha numa cópia isolada.
3. Revise as transferências e autorize `node --test` a cada solicitação do roteiro. Em **Revisar entrega**, confira o diff e a verificação antes de aplicar.
4. Feche e reabra a ADE para conferir o histórico. Projetos Órbita abertos em versões anteriores conservam suas configurações. O roteiro mostra como importar o exemplo se for preciso.

## Atualizar e remover

Feche a ADE antes de instalar outra versão. Guarde uma cópia dos seus projetos e siga o procedimento de backup descrito nas notas da versão instalada antes de trocar de versão. Use o novo DEB ou NSIS para atualizar pelo respectivo instalador. No macOS, copie o novo bundle de acordo com a instrução da versão. Reabra o mesmo workspace e confira o histórico e os arquivos antes de remover qualquer backup.

Para desinstalar, remova o pacote `ade` pelo gerenciador de pacotes no Linux, use **Aplicativos instalados** no Windows ou remova o app de **Aplicativos** no macOS. Antes de qualquer remoção de dados locais, preserve o histórico e os artefatos que deseja conservar. Os projetos ficam nas pastas que você abriu e devem continuar acessíveis depois de retirar somente o aplicativo.

## Diagnóstico

Compare a versão na janela com a versão retornada por `ade bootstrap`. Em **Configurações**, confira a seção de ferramentas detectadas e verifique se o runtime, o LSP ou o depurador corresponde ao ambiente selecionado. Se uma tentativa foi interrompida, inspecione o histórico e o estado do processo ou destino antes de repetir a ação.

Para relatar um problema, use o modelo **Relatar um problema** e informe versão, sistema, arquitetura, nome do instalador, passos e resultado observado. Revise a prévia em **Execuções → Exportar** e remova dados privados antes de anexar. [Revisão do relato de suporte](relatos-de-suporte.md) · [Roteiro de homologação nativa](homologacao-nativa.md)

## Evidência disponível

O DEB x86-64 publicado da v0.5.0 teve o SHA-256 conferido e foi extraído em uma pasta descartável. A CLI e a janela extraídas passaram no roteiro do Órbita em Linux com um perfil descartável e Xvfb. A evidência cobre o pacote publicado da v0.5.0. A matriz de instalação, atualização e remoção do candidato à v1 será registrada na #29. [Roteiro do Órbita](../tests/tutorial_window.py) · [Aceitação da v1](https://github.com/PedroLLOliveira/ade-desktop/issues/29)
