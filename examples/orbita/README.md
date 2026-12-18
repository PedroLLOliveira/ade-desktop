# Órbita

Exemplo local do ADE com uma pequena biblioteca de JavaScript.

Abra `src/orbita.mjs` e altere o arredondamento do tempo orbital.
A especificação está em `docs/contrato.md`.

## Testes

Execute `node --test` na raiz. O projeto não requer instalação de dependências.

## Faça uma revisão local com Node.js

No ADE, abra **Experimentar o ADE sem chave**. O exemplo usa Node.js no `PATH` e um roteiro fixo. O guia guarda a etapa atual por projeto.

1. Conheça o editor com `src/orbita.mjs` e `docs/contrato.md`.
2. Escolha **Importar e revisar roteiro**. Confira a configuração e use **Preparar tarefa local** para selecionar o agente Órbita, o perfil Contrato orbital e a cópia isolada. Veja o contexto e autorize o projeto se concordar. Depois inicie a tarefa.
3. Acompanhe a execução e autorize `node --test` com **Permitir uma vez**.
4. Use **Pedir ajuste** após a primeira tentativa. Peça **Inclua um teste para altitude infinita** e execute a nova tentativa a partir da proposta.
5. Abra a revisão e compare as propostas de `tests/limites.test.mjs`.
6. Comente uma linha da proposta com **Cubra altitude NaN**. Selecione o comentário em **Solicitar ajustes à IA** e confirme o envio ao roteiro local.
7. Confira a proposta corrigida e escolha **Aprovar e gravar** na confirmação.
8. Abra o terminal do Órbita e execute `node --test` para conferir os seis testes após a gravação.

Quando aberto pelo ADE, o projeto também inclui `.ade/tutorial.json` e `.ade/tutorial.mjs`. O roteiro cria o teste inicial em uma cópia e só altera versões que ele próprio gera. O exercício básico `.ade/config.json` com `.ade/demo.mjs` continua disponível para uso pela CLI.


## Canteiro de Obras

Depois de importar `.ade/config.json`, abra **Fluxos → Clonar Canteiro de Obras**.
Habilite **Comandos** na política do workspace. O Engenheiro planeja os testes e o Pedreiro cria a entrega em cópia isolada. Confira cada transferência e autorize `node --test` primeiro no Pedreiro e depois no Servente. O Servente roda a verificação obrigatória sobre uma cópia da entrega e usa essa versão na revisão. Em **Revisar entrega**, confira a evidência vinculada ao diff e aprove o conteúdo completo do arquivo verificado.
O mesmo fluxo está em `.ade/flows/canteiro.json` para importar na janela ou executar pela CLI.

## Experimente com um modelo

Anexe o contrato e peça uma revisão das unidades de medida. Depois, em uma
cópia isolada, peça um teste para uma altitude infinita.
Confira a alteração em Revisão e execute a suíte antes de aplicá-la.
