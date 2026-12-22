# Licenças da distribuição

A ADE Desktop e o SDK adotam Apache-2.0 desde a [decisão registrada em 43610d7](https://github.com/PedroLLOliveira/ade-desktop/commit/43610d7). Veja [LICENSE](../LICENSE), [NOTICE](../NOTICE) e os [arquivos próprios do SDK](../examples/sdk). O SDK 1.0.0 distribui exemplos Node sem dependências npm de produção.

## Onde encontrar os avisos

| Distribuição | Local |
| --- | --- |
| DEB Linux x64 | `/usr/lib/ADE/licenses/` |
| Windows x64 | `licenses\` na pasta de instalação |
| macOS ARM64 | `ADE.app/Contents/Resources/licenses/` |
| Fontes | `LICENSE`, `NOTICE`, [licenses/](../licenses) e [scripts/notice-inputs/](../scripts/notice-inputs) |
| TGZ do SDK | `package/LICENSE` e `package/NOTICE` |

Nos instaladores, os arquivos de terceiros ficam em `third-party/`. Os índices referenciam os textos por número. Um mesmo texto pode atender vários pacotes.

- [Rust](../licenses/DEPENDENCIAS-RUST.txt) relaciona as versões resolvidas para cada alvo com a funcionalidade `custom-protocol`. Inclui as ferramentas de compilação e indica onde obter os fontes de cada crate, inclusive as sob MPL-2.0. Essa lista é mais ampla que o código ligado ao executável.
- [Frontend](../licenses/DEPENDENCIAS-FRONTEND.txt) cobre os pacotes de produção do lockfile, inclusive os ícones de interface Lucide React 0.540.0. Inter 5.3.2 e JetBrains Mono 5.3.1 têm cópias separadas da OFL-1.1. Os ícones do aplicativo vêm de [src-tauri/icons](../src-tauri/icons) desde a importação inicial do projeto em e8f4f56. As capturas de [docs/images](images) acompanham as fontes.
- [Componentes nativos](../licenses/COMPONENTES-NATIVOS.txt) identifica SQLite 3.53.2 embarcado, o carregador estático WebView2 x64 do pacote Microsoft.Web.WebView2 1.0.3800.47, NSIS 3.13, Modern UI 2 e nsis_tauri_utils 0.6.1. O runtime WebView2, WebKitGTK, GTK e os frameworks da Apple são componentes do ambiente de execução. A arquitetura de referência usa o carregador WebView2 da crate `webview2-com-sys`.

## Como atualizar

No checkout da revisão, use o Rust e o Node do projeto. A geração precisa dos pacotes resolvidos por Cargo e npm.

```sh
npm ci
mkdir -p .local
python3 scripts/license-inventory.py > .local/licencas.json
python3 scripts/license-inventory.py --write-notices
python3 scripts/license-inventory.py --check-notices
python3 tests/release_assets.py
```

Para inspecionar somente um alvo no JSON, acrescente, por exemplo, `--target x86_64-pc-windows-msvc`. Os dois comandos de avisos sempre usam os três alvos. Revise o diff dos textos, expressões SPDX e fontes antes de enviar as mudanças.

1. Quando uma crate vier sem o aviso na raiz, confira a revisão em `.cargo_vcs_info.json`. Registre o repositório, a revisão, o pacote e os textos em [rust.json](../scripts/notice-inputs/rust.json). O gerador verifica a revisão e rejeita referências obsoletas. Para `selectors` o texto MPL-2.0 é o mesmo de `cssparser`. Para a família `objc2` mantemos a nota do projeto acerca dos SDKs da Apple e os termos MIT a que ela remete.
2. Ao mudar de empacotador, confira no log do Windows as versões de NSIS e do plugin. Compare os arquivos de origem pelos SHA-256 registrados. Para o carregador, compare `build/native/x64/WebView2LoaderStatic.lib` no NuGet com o arquivo `x64/WebView2LoaderStatic.lib` da crate. Confira também a versão em `sqlite3/sqlite3.h`. Atualize o aviso nativo e as referências de `native_review` após a revisão. A CI sinaliza mudanças da CLI Tauri, do carregador e de SQLite.
3. Atualize os textos OFL com os arquivos LICENSE do Fontsource. Ao trocar imagens, ícones ou outras bibliotecas embarcadas, registre a origem e confira os avisos adicionais manualmente. A coleta automática lê arquivos de licença e avisos na raiz dos pacotes.
4. A CI recompõe os índices no Linux e compara cada arquivo instalado com a cópia do checkout nas três plataformas. O resultado entra em `distribution.json` como `checks.notices`. A montagem confere o manifesto, a licença e o aviso dentro do TGZ do SDK contra a tag e verifica todo o ZIP de fontes.
