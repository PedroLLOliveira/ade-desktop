# Escolha da interface desktop

## Decisão

Manter React, CodeMirror e xterm.js nesta versão. O protótipo Preact reduziu os bytes enviados ao navegador no Linux, com aumento na latência de digitação. Yew manteve o editor e o terminal em JavaScript e acrescentou a ponte WebAssembly. Os ganhos medidos não justificam trocar a implementação inteira.

## Método

A [referência do aplicativo v0.4.0](desempenho-linux.md) teve abertura p95 de 2.774,62 ms, PSS de 203,18 MiB aos 60 segundos e digitação p95 de 102 ms no Linux. Os protótipos abaixo medem um recorte, com outro protocolo. Compare apenas variantes no mesmo ensaio.

O [roteiro reproduzível](https://github.com/PedroLLOliveira/ade-desktop/tree/7c327285609edb4da29b3baf704253c61bb3b6cf/tests/interfaces) abre o Órbita com a mesma ponte Tauri. Usa um aquecimento e cinco rodadas alternadas por variante. Exige edição com acentos, foco, atalho de salvar, resultado 42 no terminal e quatro conversas simultâneas. A abertura é a mediana até o editor receber foco. A memória é a mediana da PSS após dois segundos. A digitação mede o p95 de 500 inserções até dois quadros. Os tamanhos em bytes medem o frontend e o executável de teste comprimidos com gzip. O instalador completo inclui outros componentes.

| Ensaio | Variante | Abertura (ms) | PSS (MiB) | Digitação (ms) | Frontend (B) | Executável (B) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [Linux-local](evidencias/interfaces/Linux-local.json) | react | 1457.61 | 176.15 | 32 | 293339 | 10295981 |
| [Linux-local](evidencias/interfaces/Linux-local.json) | preact | 1354.36 | 174.37 | 43 | 231503 | 10240459 |
| [Linux-local](evidencias/interfaces/Linux-local.json) | yew | 1455.86 | 181.31 | 30 | 320500 | 10320726 |

## Custo de manutenção e limites

- **React** mantém o estado da aplicação, as integrações de teclado e o ciclo de vida dos componentes existentes. O próximo alvo é reduzir a atualização de conteúdo fora do editor enquanto o usuário digita.
- **Preact** reutiliza JSX, o DOM e os comandos IPC. Uma migração exigiria verificar os componentes de diálogo, foco, efeitos e a compatibilidade das dependências com a camada de compatibilidade. No Linux local o ganho de abertura veio acompanhado de piora no p95 de digitação.
- **Yew** usa Rust na WebView. Cada atualização do painel cruza a fronteira JavaScript e WebAssembly. CodeMirror e xterm.js continuam necessários. A construção requer outra cadeia de compilação e a política de conteúdo deve permitir o módulo Wasm. A prova usa um executável separado.
- **Rust nativo** exigiria substituir ou incorporar os dois controles web e refazer a integração com leitores de tela, IME, atalhos, clipboard e seleção no terminal em cada sistema. Não há dados de uma implementação nativa equivalente que justifiquem esse custo.

O roteiro valida nomes acessíveis, estrutura, foco, composição sintética e Ctrl+S ou ⌘S. Leitor de tela, IME físico e comportamento de uma sessão longa exigem avaliação complementar. Qualquer novo protótipo deve preservar o frontend atual como alternativa até demonstrar paridade de edição, terminal, revisão, acessibilidade e persistência nos três sistemas.
