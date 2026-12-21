# ADE orientado à tarefa

[Plano da sprint](README.md) · [Auditoria](../auditoria-usabilidade.md) · [Telas atuais](../fluxo-orbita.md)

## Visão

O desenvolvedor descreve uma funcionalidade, escolhe uma estratégia, coordena agentes, acompanha e orienta o trabalho, revisa código, solicita correções, compara versões, aprova e conclui a entrega. A tarefa é o ponto de retorno em cada etapa. Preservar o editor, o terminal, o controle de permissões e a revisão isolada.

As telas abaixo são propostas. As capturas da auditoria documentam a experiência anterior. Os termos e padrões visuais devem ser validados pelo usuário na sessão final.

## Área de trabalho

~~~text
ADE   Projeto ▾       Buscar arquivos e comandos        Configurações
─────────────────────────────────────────────────────────────────────
Barra  Explorador    usuario.ts ×   Revisão ×       Agente   +  Histórico
       src           Código e abas                  Criar cadastro
       services                                     ✓ Planejamento
       usuario.ts                                   ✓ Implementação
                                                    ● Testes
                                                    ○ Revisão
                                                    3 arquivos +128 −32
                     Terminal  Problemas  Logs       Ver alterações
                     $ npm test                     Pedir ajuste…   ↑
─────────────────────────────────────────────────────────────────────
main   Sincronizado   Local    1 tarefa ativa                    UTF-8
~~~

Manter o editor central. Painéis ajustáveis, recolhíveis com um clique e maximizáveis temporariamente. Salvar organização por projeto. Preservar foco, cursor e rolagem. Mostrar apenas informações relevantes à página. Dar prioridade ao código em janelas pequenas e tornar quebra de linha fácil de encontrar.

Barra lateral em grupos. Primeiro Explorador, Pesquisa, Git e Executar e depurar. Depois Tarefas e agentes, Fluxos e Revisões. Na base, Notificações e Configurações. Laboratório, perfis, provedores e adaptadores continuam acessíveis. Destacar seção ativa e pendências. Incluir voltar, avançar, recentes, menus de contexto, atalhos personalizáveis, paleta e busca de configurações.

## Conversa, tarefa e execução

~~~text
Agente                                      Histórico  +
Como posso ajudar?
Criar funcionalidade · Corrigir problema · Revisar · Explicar
┌──────────────────────────────────────────────────────┐
│ Implemente autenticação com JWT                      │
│ + Anexar      @ Contexto                           ↑ │
└──────────────────────────────────────────────────────┘
Implementar ▾       Modelo ▾       Cópia protegida ▾
~~~

Mostrar mensagem, modelo, modo, contexto, acesso e envio. Opções avançadas reúnem motor de execução, adaptadores, limites, temperatura quando disponível, MCP, restrições, parâmetros e ambiente. Divulgar riscos antes de executar. Apresentar permissões em linguagem direta. Usar “Projeto” para workspace, “Instruções do agente” para perfil, “Estado registrado” para snapshot, “Configuração do projeto” para arquivo versionável e “O que será enviado à IA” para contexto composto. Distinguir confiança no projeto de acesso da tarefa.

| Modo | Resultado esperado |
|---|---|
| Perguntar | Responder sobre o projeto com leitura |
| Planejar | Produzir plano antes da implementação |
| Implementar | Propor mudanças em cópia protegida |
| Revisar | Identificar problemas e comentar o código |
| Executar fluxo | Coordenar etapas e agentes após confirmação |

~~~text
Autenticação de usuários                                Em execução
Conversa   Plano   Execução   Alterações   Testes   Histórico
✓ Analisar arquitetura e implementar serviço
● Executando testes unitários   12/18   npm run test     02:34
○ Revisão e aprovação
auth.service.ts +82 −12    usuario.ts +31 −8    auth.test.ts +54
Ver alterações      Detalhes técnicos      Interromper
Pedir ajuste durante a execução…                                  ↑
~~~

Reunir objetivo, conversa, agentes, plano, fluxo, arquivos, verificações, aprovações, comentários, tentativas, duração e custo. Indicar o que está acontecendo, arquivo atual, última atividade, concluído, impedimentos e ação humana possível. Manter logs técnicos recolhidos. Exibir somente métricas conhecidas, inclusive progresso, custo e testes. Permitir ver alterações enquanto disponíveis e voltar à execução sem perder posição.

## Fluxos

~~~text
Planejamento (Arquiteto)
    ├── Backend (Java) ───┐
    └── Frontend (React) ─┴── Testes (QA) ── Revisão humana
~~~

Separar criar e acompanhar. Editor visual com arrastar e soltar, alternativa por teclado, conexões, paralelismo, condições, aprovações, duplicação, modelos, validação, formulário e JSON. Exibir detalhes da etapa em painel lateral. Permitir pedir pela conversa “Implemente o cadastro de clientes utilizando o fluxo completo de desenvolvimento”. Antes de começar, mostrar fluxo, agentes, contexto compartilhado e permissões. Cancelar sem efeitos.

| Estado | Cor e sinal além da legenda |
|---|---|
| Aguardando | Cinza e relógio |
| Executando | Azul e indicador de atividade com movimento reduzido quando solicitado |
| Concluído | Verde e confirmação |
| Falhou | Vermelho e mensagem de erro |
| Aguardando aprovação | Amarelo e ação necessária |
| Cancelado | Cinza e ícone de cancelamento |
| Reutilizado | Roxo e indicador de reaproveitamento |

## Revisão

~~~text
Revisão · Autenticação                         +128 −32   4 arquivos
✓ usuario.ts     auth.service.ts       Unificada | Lado a lado
● auth.ts  2     42 + function validarToken(token) {
○ teste.ts       43 +   return jwt.verify(token, secret)
○ routes.ts           João · Trate o erro de token expirado.
                      Responder    Editar    Resolver
                 44 + }
2 comentários pendentes
Descartar            Solicitar ajustes à IA           Aprovar e aplicar
~~~

Selecionar linhas e intervalos, comentar o arquivo, marcar como revisado, aceitar e rejeitar trechos. Permitir responder, editar e resolver. Revisar o conteúdo selecionado antes de enviar ao agente. Preservar versão anterior, comparar tentativas e filtrar última rodada. Cada nova tentativa deve ler a proposta anterior. Manter o original protegido até a aprovação. Preservar o tratamento de conflito e o salvamento explícito de buffers.

## Configurações, recuperação e início

~~~text
Configurações     Buscar configurações…
Geral             Provedores de IA
Aparência         OpenAI       Conectado
Editor            Anthropic    Configurar
Terminal          Ollama       Conectado
Git               Adicionar provedor     Testar conexão
IA                Provedor ▾   Chave protegida   Modelo ▾
Projeto           Resultado do teste
Ambientes                         Cancelar   Salvar
Avançado
~~~

Em IA, agrupar provedores, agentes, ferramentas e permissões. Cada opção explica finalidade, escopo, valor, padrão, restauração e impacto. Evitar JSON obrigatório nos casos comuns. Os provedores e estados acima ilustram o layout.

Exemplo de erro. “Não foi possível iniciar o Claude Code. O programa não foi encontrado neste computador.” Oferecer Ver instruções, Trocar agente, Tentar novamente e Detalhes técnicos. Adaptar causa e ação para conexão, chave, modelo, permissão, conflito, testes, dependências, interrupção, contexto e custo. Preservar a tarefa após erros.

Primeira abertura com Abrir projeto existente, Experimentar o ADE sem chave, Configurar minha IA e Pular introdução. No Órbita apresentar um roteiro com progresso recuperável.

1. Conhecer o editor.
2. Executar uma tarefa local.
3. Acompanhar o agente.
4. Pedir ajuste.
5. Revisar alterações.
6. Comentar uma linha e pedir correção.
7. Aprovar a implementação.
8. Executar os testes.

## Sistema visual e usabilidade

| Uso | Cor proposta |
|---|---|
| Fundo, painéis, superfícies elevadas, bordas | #101216, #16191E, #1D2128, #2B3039 |
| Texto principal e secundário | #E6EDF3, #A6AFBD |
| Marca e informação | #48D7B0, #60A5FA |
| Sucesso, atenção, erro | #4ADE80, #FBBF24, #F87171 |

Inter para interface e JetBrains Mono para código. Títulos de página 20–24 px, seções 15–16, interface 13–14, informação secundária 12–13, código 14–16 e mensagens 14–15. Espaçamento de 4, 8, 12, 16, 24 e 32 px. Oferecer densidades compacta e confortável. Reduzir divisórias, bordas e ruído. Identificar ícones e distinguir a ação principal das secundárias. Ajustar combinações após medir contraste.

Aplicar as heurísticas de Nielsen em cada tela. Estado visível, linguagem familiar, controle e recuperação, consistência, prevenção de erros, reconhecimento das opções, eficiência por atalhos, minimalismo, mensagens acionáveis e ajuda contextual. Objetivo de acessibilidade WCAG 2.2 AA nos componentes aplicáveis, com evidência de teclado, foco, contraste e leitor de tela.

Referências de design para a equipe. VS Code para organização, Cursor para integração do editor com IA, Windsurf para continuidade, Claude Code para interação, GitHub para revisão, IntelliJ IDEA para configurações, Linear para hierarquia, Figma para painéis, n8n para fluxos e GitHub Actions para acompanhamento. Preservar a identidade do ADE.
