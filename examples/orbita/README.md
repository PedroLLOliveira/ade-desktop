# Órbita

Exemplo local do ADE com uma pequena biblioteca de JavaScript.

Abra `src/orbita.mjs` e altere o arredondamento do tempo orbital.
A especificação está em `docs/contrato.md`.

## Testes

Execute `node --test` na raiz. O projeto não requer instalação de dependências.

## Faça uma revisão local com Node.js

1. Leia `.ade/demo.mjs`. O roteiro executa uma tarefa fixa, sem modelo ou chave.
2. Em **Configurações → Workspace → Arquivo versionável**, escolha **Importar e revisar**.
   Confira `.ade/config.json` e aplique a configuração no exemplo.
3. Abra uma tarefa com **Ctrl L**, selecione **Órbita · Testes de limite**, perfil
   **Contrato orbital**, ambiente **Local** e modo **Cópia isolada**.
4. Peça **Teste uma altitude negativa**. Confira **Ver contexto**. Autorize o
   exemplo se concordar com os comandos e inicie a execução.
5. Na conversa, confira o comando `node --test` e clique em **Permitir uma vez**.
6. Em **Revisão**, examine `tests/limites.test.mjs`, confira o resultado dos
   quatro testes e selecione o trecho que deseja aplicar. O exercício preserva arquivos existentes.


## Canteiro de Obras

Depois de importar `.ade/config.json`, abra **Fluxos → Clonar Canteiro de Obras**.
Habilite **Comandos** na política do workspace. O Engenheiro planeja os testes e o Pedreiro cria a entrega em cópia isolada. Confira cada transferência e autorize `node --test` primeiro no Pedreiro e depois no Servente. O Servente roda a verificação obrigatória sobre uma cópia da entrega e usa essa versão na revisão. Em **Revisar entrega**, confira a evidência vinculada ao diff e aprove o conteúdo completo do arquivo verificado.
O mesmo fluxo está em `.ade/flows/canteiro.json` para importar na janela ou executar pela CLI.

## Experimente com um modelo

Anexe o contrato e peça uma revisão das unidades de medida. Depois, em uma
cópia isolada, peça um teste para uma altitude infinita.
Confira a alteração em Revisão e execute a suíte antes de aplicá-la.
