# Adaptadores de exemplo para a ADE

Este pacote contém dois executáveis Node.js e as funções `provider` e `environment`. O protocolo versão 1 usa entrada e saída padrão. Os processos podem ser atualizados sem recompilar o aplicativo.

## Instalar o SDK publicado fora do repositório

O [SDK 1.0.0](https://github.com/PedroLLOliveira/ade-desktop/releases/tag/v0.4.2) tem versão própria e pode ser instalado em qualquer projeto Node.js 20 ou superior. O número de versão do pacote é independente da versão da ADE. Em uma pasta de teste vazia, baixe o pacote e o manifesto da release.

```sh
gh release download v0.4.2 --repo PedroLLOliveira/ade-desktop \
  --pattern ade-exemplo-adaptadores-1.0.0.tgz --pattern SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./ade-exemplo-adaptadores-1.0.0.tgz
```

Cadastre um provedor usando `node` e o caminho absoluto para `node_modules/ade-exemplo-adaptadores/provider.mjs`. Em **Configurações → Adaptadores → Verificar adaptador**, selecione o ambiente e consulte o manifesto. Um provedor v1 apresenta as capacidades e acessos que declara. Depois selecione o runtime cadastrado em uma tarefa de leitura e confira a resposta. Use **Desativar adaptador** para retirá-lo das novas tarefas preservando as execuções anteriores.

Para criar um provedor independente, salve `meu-provedor.mjs` no projeto onde instalou o SDK e cadastre esse caminho na ADE. Essa mudança usa o mesmo executável da ADE.

```js
import { provider } from 'ade-exemplo-adaptadores'

await provider(
  { name: 'Eco local', capabilities: [], access: ['prompt'] },
  async ({ prompt }) => ({ text: 'Recebido · ' + prompt.length + ' caracteres', cost: 0 }),
)
```

## Compilar o pacote a partir do código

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

## Compatibilidade do protocolo

- A opção `--ade-describe` devolve um único manifesto em stdout e termina. A ADE aceita um manifesto com `version: 1` e `kind: "provider"` ou `"environment"`, conforme o cadastro. A consulta aceita até 64 KiB e espera até 10 segundos. A ADE mostra um diagnóstico resumido sem expor a linha de comando ou o stderr do processo.
- O provedor recebe `version: 1`, `method: "complete"`, modelo, prompt e limite de saída. Use uma linha JSON por evento. A resposta termina com `result`. Use `error` para falhas do provedor. O tempo de execução depende do limite da tarefa.
- O adaptador de ambiente recebe a chamada `exec` como descrita acima. Preserve stdin, stdout, stderr e o código de saída do programa. O auxiliar de arquivos da ADE usa um pedido JSON v1 por processo, com ID, método e parâmetros. Sua resposta devolve o mesmo ID e um resultado ou erro. A ADE aguarda até 90 segundos por chamada ao auxiliar.
- Acrescente campos opcionais para evoluir dentro da v1. Para uma alteração incompatível, use uma versão maior e mantenha um executável compatível com v1 enquanto precisar atender esta ADE. A lista de capacidades é declarativa. Verificar o manifesto não certifica isolamento nem disponibilidade do modelo.

## Teste do pacote instalado

No Linux, depois de compilar a CLI, execute na raiz do projeto

```sh
ADE_BIN="$PWD/target/release/ade" \
ADE_SDK="$PWD/.local/sdk-check/node_modules/ade-exemplo-adaptadores" \
python3 tests/sdk.py
```

A suíte inspeciona os manifestos, abre um terminal real, edita arquivos, rejeita uma gravação desatualizada, executa um comando de verificação e bloqueia uma escrita após mudança de destino. O teste aceita tanto um pacote gerado localmente quanto o pacote baixado da release.

O SDK e os exemplos usam [Apache-2.0](LICENSE).
