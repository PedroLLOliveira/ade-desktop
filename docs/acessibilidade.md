# Teclado e leitor de tela no Linux

Use **Tab** e **Shift+Tab** para percorrer os controles. **Enter** ativa a opção em foco. Em diálogos, **Esc** volta ao controle que abriu a janela. Na edição e no terminal, **Esc** seguido de **Tab** ou **Shift+Tab** transfere o foco para a interface. O primeiro **Esc** também pode ser recebido pelo programa no terminal.

**Ctrl+K** abre a paleta fora do terminal. No terminal, o programa em primeiro plano recebe essa combinação. **Ctrl+Shift+C** e **Ctrl+Shift+V** copiam e colam no terminal. Ao editar texto com um método de entrada, finalize a composição antes de acionar comandos. A ADE preserva as combinações com AltGr e as teclas de composição para a entrada de texto.

## Reproduzir

Use o build da janela com a interface embarcada e a CLI correspondente. Por padrão os testes procuram `target/release/ade-desktop` e `target/release/ade`. Você também pode indicar caminhos absolutos em `ADE_APP` e `ADE_BIN`. Instale as dependências de teste descritas em [validação](validacao.md) e tenha Node.js no PATH.

| Roteiro | Cobertura |
| --- | --- |
| `xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u tests/accessibility_window.py` | Oito etapas do Órbita por teclado, retomada, recusa e aprovação, histórico, revisão, teste e aplicação. Confere foco em janelas, edição, paleta, atalhos, zoom, tamanho de controles e contraste. |
| `python3 -u tests/terminal_composition.py` | Em outro display Xvfb, seleciona o teclado internacional, compõe uma vogal com acento no CodeMirror e outra no xterm.js, e executa um comando local que só produz o texto esperado quando a entrada está íntegra. Requer `xdotool` e `setxkbmap`. |
| `bash scripts/test-reader.sh` | Inicia Orca, AT-SPI e Speech Dispatcher num barramento e display isolados. Confere os nomes e o foco na árvore de acessibilidade e os pedidos de fala. O módulo de saída é silencioso. Requer também Orca, D-Bus, Speech Dispatcher e os bindings Python de AT-SPI. |
| `xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/privacy_window.py` | Enter durante composição no título da tarefa, cancelamento e retorno do foco ao abrir e fechar revisões. |

## Alcance da rodada de 21 de dezembro de 2026

Ubuntu 24.04.5 x86_64, GTK 3.24.41, WebKitGTK 2.52.6, Orca 46.1 e AT-SPI 2.52.0. A verificação em janela de 1000 × 680 com zoom de 200% mediu uma área de 500 × 340 CSS px. Os dez pares da paleta avaliados passaram nos critérios do teste de 4,5 para texto e 3 para foco e borda. O Orca identificou o salto ao conteúdo, a entrada no Órbita, a busca nas configurações, o filtro da paleta e a volta ao botão que abre a busca.

O teste com teclado internacional detectou a repetição de texto no terminal quando o WebKitGTK enviava o fim da composição de uma tecla morta sem o início correspondente. A correção mantém o evento de entrada já aceito e descarta o segundo envio. O teste de composição com Ctrl+K também protege a linha atual contra o comando de edição do CodeMirror.

Esta evidência cobre o Linux com X11 e os cenários descritos. Não mede qualidade de voz, nem cobre todos os métodos de entrada, tecnologias assistivas ou atalhos do sistema. Repita a [homologação nativa](homologacao-nativa.md) no Windows e no macOS.
