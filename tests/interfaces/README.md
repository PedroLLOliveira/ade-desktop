# Comparação de interfaces da ADE

O teste usa o mesmo núcleo, a mesma WebView de cada sistema, o Órbita, o CodeMirror e o xterm.js em três executáveis temporários. React e Preact usam o mesmo JSX. Yew renderiza a mesma estrutura em Rust compilado para WebAssembly. Somente o executável de teste aceita WebAssembly. Os arquivos de entrada ficam em `.local/` e os executáveis em `target/release/examples/`. A distribuição da ADE continua usando a interface de `src/`.

## Reprodução

Na raiz do repositório, em uma máquina com Git, Node.js 22.13 ou mais recente, Rust 1.96.1, Python 3.12 e as dependências de desenvolvimento do Tauri, use um terminal Bash. A instalação abaixo busca o wasm-bindgen 0.2.130 com o SHA-256 fixado para Linux x64, Windows x64 ou macOS ARM64.

```sh
npm ci
npm ci --prefix tests/interfaces --ignore-scripts
rustup target add wasm32-unknown-unknown
python3 tests/interfaces/bindgen.py
export PATH="$PWD/.local/ui-tools:$PATH"
python3 -u tests/interfaces/measure.py --report .local/ui-comparison.json
```

No Windows, use `python` se o executável não se chamar `python3`. Em Linux sem sessão gráfica, substitua o último comando pelo seguinte.

```sh
WEBKIT_DISABLE_DMABUF_RENDERER=1 GDK_BACKEND=x11 SHELL=/bin/sh \
  xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u tests/interfaces/measure.py
```

A execução manual de **Build ADE Desktop** com `compare_interfaces` marcado e `upload_installers` desmarcado executa o mesmo teste nos três sistemas. Baixe os artefatos `ui-comparison-*`. A opção fica desativada para builds de distribuição.

## Leitura do relatório

Cada variante tem uma execução de aquecimento, seguida de cinco medições em ordem alternada. Cada abertura cria um perfil descartável, exercita o atalho de salvar com acentos, inicia um terminal, exige o resultado 42 do Node e mantém quatro processos locais publicando eventos enquanto o editor recebe cem caracteres. Os comandos e as respostas ficam no computador. Nenhum provedor autenticado participa.

- `startupMedianMs` é a mediana entre a entrada em `main` e o editor com foco após duas chamadas de `requestAnimationFrame`. Inclui o IPC de sinalização.
- `idleMedianMiB` soma PSS da aplicação, WebView e auxiliares após dois segundos de repouso com o terminal aberto. `null` indica ausência de PSS para algum desses processos. O terminal e as ferramentas externas não entram na soma.
- `typingP95Ms` usa o percentil 95 das 500 amostras agrupadas, da inserção sintética até dois quadros. O relatório conserva as amostras e a sequência de eventos de cada sessão.
- `bytes` e `gzip` medem HTML, JavaScript, Wasm incorporado e CSS. `hostBytes` e `hostGzipBytes` incluem o executável de teste com a interface embutida, sem instalador, CLI ou arquivos de licença.

A verificação cobre a estrutura semântica, o foco, composição sintética, atalhos e o conteúdo salvo. Teclado físico, tecnologias assistivas e IME do sistema exigem provas adicionais. Compare variantes dentro de uma execução no mesmo sistema. A medição do aplicativo completo usa [outro protocolo](../../docs/validacao.md), com trinta aberturas e um minuto de repouso.
