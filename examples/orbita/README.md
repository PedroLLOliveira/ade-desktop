# Órbita

Exemplo local do ADE com uma pequena biblioteca de JavaScript.

Abra `src/orbita.mjs` e altere o arredondamento do tempo orbital.
A especificação está em `docs/contrato.md`.

## Testes

Execute `node --test` na raiz. O projeto não requer instalação de dependências.

## Faça uma revisão local com Node.js

No ADE, abra **Experimentar o ADE sem chave**. O exemplo usa Node.js no `PATH` e um roteiro fixo. O guia guarda a etapa atual por projeto.

1. Conheça o editor com `src/orbita.mjs` e `docs/contrato.md`.
2. Se o projeto veio de uma versão anterior e o guia solicitar, escolha **Importar e revisar roteiro** e confira a configuração. Use **Preparar tarefa local** para selecionar o agente Órbita, o perfil Contrato orbital e a cópia isolada. Veja o contexto e autorize o projeto se concordar. Depois inicie a tarefa.
3. Acompanhe a execução e autorize `node --test` com **Permitir uma vez**.
4. Use **Pedir ajuste** após a primeira tentativa. Peça **Inclua um teste para altitude infinita** e execute a nova tentativa a partir da proposta.
5. Abra a revisão e compare as propostas de `tests/limites.test.mjs`.
6. Comente uma linha da proposta com **Cubra altitude NaN**. Selecione o comentário em **Solicitar ajustes à IA** e confirme o envio ao roteiro local.
7. Confira a proposta corrigida e escolha **Aprovar e gravar** na confirmação.
8. Abra o terminal do Órbita e execute `node --test` para conferir os seis testes após a gravação.

Quando aberto pelo ADE, o projeto também inclui `.ade/tutorial.json` e `.ade/tutorial.mjs`. O roteiro cria o teste inicial em uma cópia e só altera versões que ele próprio gera. O exercício básico `.ade/config.json` com `.ade/demo.mjs` continua disponível para uso pela CLI.


## Canteiro de Obras

A primeira abertura também registra o fluxo de três papéis. Você pode usar o arquivo `.ade/flows/canteiro.json` pela CLI.

1. Em **Fluxos → Fluxos salvos**, escolha **Canteiro de Obras · Órbita**. Em
   **Ver plano**, confira o Engenheiro em leitura, o Pedreiro em cópia isolada
   e o Servente revisando a entrega.
2. Clique em **Executar fluxo**. Em **Revisar transferência**, confira o plano do
   Engenheiro antes de aprovar o envio ao Pedreiro. Quando a conversa pedir
   `node --test`, revise o comando e escolha **Permitir uma vez**.
3. Confira o patch e os testes na transferência ao Servente. Autorize a
   verificação vinculada à entrega quando a ADE pedir. Em **Revisar entrega**,
   compare o diff com a verificação. Aplique a proposta se quiser gravar os
   testes no projeto.
4. Feche e reabra a ADE. Em **Tentativa do fluxo**, volte à execução concluída.
   Em **Execuções → Origem e transferências**, confira de onde vieram os dados.

Cada etapa tem uma tentativa própria. As etapas recebem os dados selecionados
na transferência. A proposta fica na cópia isolada até a sua aprovação.

### Configurações do exemplo

A primeira abertura registra a configuração incluída na ADE. Projetos Órbita já
abertos conservam seus agentes, fluxos salvos e alterações. Para carregar o
modelo em uma cópia antiga, revise `.ade/config.json` em **Configurações →
Workspace → Arquivo versionável** e aplique a configuração se quiser adotá-la.
Em **Fluxos → Importar JSON**, use `.ade/flows/canteiro.json` e clique em
**Salvar**.

Se não houver Node.js no ambiente **Local**, confira as ferramentas detectadas em
**Configurações** e reabra a ADE depois de instalar o Node.js.

## Experimente com um modelo

Anexe o contrato e peça uma revisão das unidades de medida. Depois, em uma
cópia isolada, peça um teste para uma altitude infinita.
Confira a alteração em Revisão e execute a suíte antes de aplicá-la.
