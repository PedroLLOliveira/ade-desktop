# Órbita

Exemplo local do ADE com uma pequena biblioteca de JavaScript.

Abra `src/orbita.mjs` e altere o arredondamento do tempo orbital.
A especificação está em `docs/contrato.md`.

## Testes

Execute `node --test` na raiz. O projeto não requer instalação de dependências.

## Faça uma revisão local com Node.js

1. Na tela inicial, escolha **Explorar projeto de exemplo**. A primeira abertura
   deixa o agente e o Canteiro de Obras disponíveis. Para uma cópia antiga, leia
   a seção sobre as configurações abaixo.
2. Leia `.ade/demo.mjs`. O roteiro executa uma tarefa fixa com Node.js.
3. Abra uma tarefa com **Ctrl L**, selecione **Órbita · Testes de limite**, perfil
   **Contrato orbital**, ambiente **Local** e modo **Cópia isolada**.
4. Peça **Teste uma altitude negativa** e abra **Ver contexto**. Confira os
   documentos do perfil. Clique em **Voltar**, depois em **Executar**, e confirme
   a confiança no workspace.
5. Na conversa, confira o comando `node --test` e clique em **Permitir uma vez**.
6. Em **Revisão**, examine `tests/limites.test.mjs`, confira o resultado dos
   quatro testes e selecione o trecho que deseja aplicar. O exercício preserva arquivos existentes.


## Canteiro de Obras

Depois de importar `.ade/config.json`, abra **Fluxos → Clonar Canteiro de Obras**.
Habilite **Comandos** na política do workspace. O Engenheiro planeja os testes e o Pedreiro cria a entrega em cópia isolada. Confira cada transferência e autorize `node --test` primeiro no Pedreiro e depois no Servente. O Servente roda a verificação obrigatória sobre uma cópia da entrega e usa essa versão na revisão. Em **Revisar entrega**, confira a evidência vinculada ao diff e aprove o conteúdo completo do arquivo verificado.
O mesmo fluxo está em `.ade/flows/canteiro.json` para importar na janela ou executar pela CLI.

## Execute um fluxo com três papéis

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
