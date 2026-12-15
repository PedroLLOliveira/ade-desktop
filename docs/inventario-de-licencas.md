# Inventário de licenças da distribuição

Gere o inventário a partir do checkout que produziu os instaladores. O relatório usa as dependências declaradas nos manifestos resolvidos e registra o commit.

```sh
python3 scripts/license-inventory.py > .local/licencas.json
```

Use `--target` para conferir apenas uma plataforma. A coleta percorre as dependências Rust de compilação e execução e lê as dependências publicáveis do frontend no lockfile. Também registra a licença e as dependências declaradas no pacote do SDK. Compare esses itens com os componentes encontrados ao extrair o instalador.

| Item | Evidência para a revisão |
| --- | --- |
| Frontend | Dependências fora do conjunto de desenvolvimento no `package-lock.json`. Inter 5.3.2 e JetBrains Mono 5.3.1 declaram OFL-1.1 nos pacotes Fontsource. |
| Rust | Metadados por alvo para Linux x64, Windows x64 e macOS ARM64. Valores ausentes ficam como `null`. |
| SDK | O pacote de exemplos 1.0.0 declara executáveis e exemplos em Node, sem dependências npm de produção. |
| Instaladores e ativos | Conferir a origem dos ícones, dos componentes nativos e da ferramenta de empacotamento. Registrar o que efetivamente acompanha cada pacote. |

Antes de publicar, confronte os componentes do instalador com o inventário, recolha os textos e avisos correspondentes e verifique sua presença nas fontes, instaladores e SDK. O relatório é a entrada para essa conferência. O código da ADE e o SDK usam Apache-2.0. Os textos OFL-1.1 das fontes são guardados junto aos recursos dos pacotes da ADE. A revisão dos avisos dos demais componentes segue na matriz do candidato.
