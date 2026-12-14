# Adaptadores de exemplo para a ADE

Este pacote contém dois executáveis Node.js e as funções `provider` e `environment`. O protocolo versão 1 usa entrada e saída padrão. Os processos podem ser atualizados sem recompilar o aplicativo.

## Conferir o pacote

Na raiz do projeto ADE, com Node.js 20 ou superior e npm, execute

```sh
npm run package:sdk
npm install --prefix .local/sdk-check --ignore-scripts --no-audit --no-fund \
  ./artifacts/ade-exemplo-adaptadores-1.0.0.tgz
.local/sdk-check/node_modules/.bin/ade-provider-example --ade-describe
.local/sdk-check/node_modules/.bin/ade-environment-example --ade-describe
```

Cada consulta retorna um objeto JSON com `version`, `kind`, `name`, `capabilities` e `access`. O manifesto descreve o que o processo declara. Execute integrações de autores em quem confia.

## Provedor de demonstração

O executável conta palavras do prompt completo. Serve para testar a comunicação sem rede ou credencial.

```sh
echo '{"version":1,"method":"complete","model":"contador","prompt":"Bom dia","maxTokens":80}' \
  | node examples/sdk/provider.mjs
```

Em **Configurações → Adaptadores**, cadastre o objeto abaixo pelo editor JSON. Substitua o caminho pelo endereço absoluto do script instalado ou do exemplo. Salve e use **Palavras** como runtime da tarefa. Se você instalou o comando no PATH do aplicativo, use `["ade-provider-example"]`.

```json
{
  "id": "palavras",
  "name": "Palavras",
  "kind": "provider",
  "command": ["node", "/caminho/absoluto/provider.mjs"]
}
```

O processo recebe um pedido por stdin até EOF. Ele devolve um objeto por linha, com `version: 1` e `type` igual a `delta`, `result` ou `error`. O campo `text` do resultado contém a resposta completa. Use stderr para diagnóstico e omita métricas desconhecidas. Em `provider.mjs`, troque o contador pela função assíncrona que chama seu modelo. Mantenha as credenciais fora dos argumentos, respostas e arquivos do projeto.

## Ambiente de demonstração

Escolha uma pasta de ensaio independente. Em **Configurações → Ambientes**, cadastre uma extensão como esta, substituindo os três caminhos absolutos.

```json
{
  "id": "outra-pasta",
  "name": "Pasta de ensaio",
  "kind": "extension",
  "path": "/caminho/da/pasta",
  "command": ["node", "/caminho/absoluto/environment.mjs"],
  "helper": ["/caminho/absoluto/ade"]
}
```

O processo recebe `exec` e um argumento JSON com `version`, `root`, `cwd`, `argv`, `env`, `readOnly` e `pty`. O exemplo encaminha os descritores do terminal e as variáveis ao processo escolhido. A tarefa roda com as permissões do usuário local. Para implantar outro transporte, adapte a função que resolve o diretório e o comando. A ADE acrescenta `helper` ao comando auxiliar para acessar arquivos. O ambiente de demonstração não garante isolamento, bloqueio de gravação ou restrição de rede.

## Teste do pacote instalado

No Linux, depois de compilar a CLI, execute na raiz do projeto

```sh
ADE_BIN="$PWD/target/release/ade" \
ADE_SDK="$PWD/.local/sdk-check/node_modules/ade-exemplo-adaptadores" \
python3 tests/sdk.py
```

A suíte inspeciona os manifestos, abre um terminal real, edita arquivos, rejeita uma gravação desatualizada, executa um comando de verificação e bloqueia uma escrita após mudança de destino. O pacote é gerado localmente. Nenhum comando acima publica em um registro.
