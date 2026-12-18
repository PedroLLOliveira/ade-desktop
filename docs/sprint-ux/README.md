# Sprint única de experiência do ADE

[Visão e telas propostas](PRODUTO.md) · [Auditoria inicial e ciclo de revisão](../auditoria-usabilidade.md) · [11 capturas](../fluxo-orbita.md) · [Aceite local](ACEITE.md)

**Objetivo** — concluir uma tarefa com agentes, fluxo, ajuste durante a execução e revisão iterativa sem copiar instruções ou aprovar código incompleto. Escopo integral nesta sprint. P0 indica bloqueio do ciclo ou da entrega, P1 cobre a experiência principal e P2 completa a proposta. Todas as prioridades fazem parte do aceite.

## Como distribuir

Envie uma instrução por agente trocando apenas o número.

> Execute a INC-001 de docs/sprint-ux/INC-001.md. Leia o plano da sprint e a proposta. Implemente, teste e registre a entrega nessa INC. Trabalhe só na branch local indicada, preserve alterações existentes e pare ao concluir a INC. Sem commit, push ou publicação.

Usar a ordem da tabela, uma INC em edição por vez na mesma árvore. As dependências indicam requisitos funcionais. A sequência também evita colisões em arquivos compartilhados. Não há necessidade de agentes simultâneos. O estado oficial fica na ficha de cada INC. Iniciar em Pendente, passar para Em execução, depois Verificada localmente ou Bloqueada com causa. Se faltar pré-requisito, registrar a pendência e não assumir a outra INC. Uma entrega técnica não equivale a aceite do usuário.

## Acordo de trabalho

- Uma sprint, uma branch local existente `feat/interacoes-no-chat`. Conferir com `git branch --show-current` e `git status --short`. Se divergir, não trocar automaticamente. Não criar branches, worktrees, commits, tags, PRs, issues remotas ou publicações. Sem stage, stash, reset, descarte ou push. Manter tudo no diretório local até nova instrução.
- Antes do plano já havia edições em `crates/ade-core/src/context.rs` e `crates/ade-core/src/types.rs`. Preservar essas e todas as mudanças presentes ao iniciar a INC. Ler os diffs antes de editar e distinguir autoria na entrega.
- Ler [arquitetura](../arquitetura.md), [validação](../validacao.md) e os trechos pertinentes da proposta e auditoria. Os caminhos nas fichas são pontos de partida. Rastrear consumidores, testes, contratos e compatibilidade. Reutilizar componentes e ferramentas do projeto.
- Usar projetos temporários e provedores locais simulados, sem serviços pagos, repositórios remotos, dados pessoais nem credenciais reais. Não reduzir isolamento, confirmação, validações ou proteção contra perda de dados. Preservar bases antigas com testes sobre cópias.
- Cada INC técnica inclui testes automatizados para comportamento novo, falha e regressão aplicável. Executar `npm run check` e `npm test` para frontend e testes Rust pertinentes para núcleo. Para interface, usar janela do build atualizado, capturar antes/depois e testar teclado e redimensionamento. Evidências locais sanitizadas em `docs/sprint-ux/evidencias/INC-NNN/` quando necessárias. Não substituir os prints da auditoria.
- Registrar alterações, arquivos, comandos, resultados, limitações e impacto na próxima INC na própria ficha. Conferir `git diff --check` e novos arquivos. Não declarar teste verde se não rodou.
- Só depois da INC-019 completa realizar a INC-020 com o usuário local. Se houver reprovação, reabrir a INC afetada nesta mesma sprint e branch, repetir integração e aceite. Aprovação não dispara envio. Aguardar autorização posterior do usuário para operações de entrega no Git.

## Fila de execução

| INC | Prioridade | Entrega | Depende de |
|---|---|---|---|
| [INC-001](INC-001.md) | P0 | Estabelecer a versão de referência local | Nenhuma |
| [INC-002](INC-002.md) | P0 | Proteger rascunhos e anexos | [INC-001](INC-001.md) |
| [INC-003](INC-003.md) | P1 | Unificar tarefa e histórico de trabalho | [INC-001](INC-001.md) |
| [INC-004](INC-004.md) | P0 | Continuar a partir da proposta isolada | [INC-003](INC-003.md) |
| [INC-005](INC-005.md) | P0 | Dar identidade e ciclo de vida aos comentários | [INC-003](INC-003.md) |
| [INC-006](INC-006.md) | P0 | Solicitar ajustes à IA pela revisão | [INC-004](INC-004.md), [INC-005](INC-005.md) |
| [INC-007](INC-007.md) | P0 | Iniciar fluxo a partir da conversa | [INC-003](INC-003.md) |
| [INC-008](INC-008.md) | P1 | Permitir ajustes durante a etapa | [INC-007](INC-007.md) |
| [INC-009](INC-009.md) | P1 | Padronizar componentes e aparência | [INC-001](INC-001.md) |
| [INC-010](INC-010.md) | P1 | Organizar a área de trabalho e navegação | [INC-002](INC-002.md), [INC-003](INC-003.md), [INC-009](INC-009.md) |
| [INC-011](INC-011.md) | P1 | Simplificar o painel e os modos da IA | [INC-007](INC-007.md), [INC-009](INC-009.md), [INC-010](INC-010.md) |
| [INC-012](INC-012.md) | P1 | Mostrar andamento e intervenções em tempo real | [INC-008](INC-008.md), [INC-010](INC-010.md), [INC-011](INC-011.md) |
| [INC-013](INC-013.md) | P1 | Reformular a tela de revisão e comparação | [INC-006](INC-006.md), [INC-009](INC-009.md), [INC-010](INC-010.md) |
| [INC-014](INC-014.md) | P1 | Tornar erros recuperáveis | [INC-002](INC-002.md), [INC-009](INC-009.md), [INC-011](INC-011.md) |
| [INC-015](INC-015.md) | P2 | Construir editor visual de fluxos | [INC-007](INC-007.md), [INC-009](INC-009.md), [INC-012](INC-012.md) |
| [INC-016](INC-016.md) | P2 | Reorganizar configurações e provedores | [INC-009](INC-009.md), [INC-010](INC-010.md), [INC-014](INC-014.md) |
| [INC-017](INC-017.md) | P2 | Guiar o primeiro uso com Órbita | [INC-011](INC-011.md), [INC-013](INC-013.md), [INC-016](INC-016.md) |
| [INC-018](INC-018.md) | P2 | Validar acessibilidade e usabilidade integrada | [INC-012](INC-012.md), [INC-013](INC-013.md), [INC-014](INC-014.md), [INC-015](INC-015.md), [INC-016](INC-016.md), [INC-017](INC-017.md) |
| [INC-019](INC-019.md) | P0 | Integrar e verificar a sprint local | [INC-018](INC-018.md) |
| [INC-020](INC-020.md) | P0 | Validação presencial pelo usuário local | [INC-019](INC-019.md) |

## Marcos dentro da mesma sprint

1. INC-001 a INC-008 cobrem referência, continuidade dos dados e passagem de contexto.
2. INC-009 a INC-014 cobrem layout, agente, acompanhamento, revisão e recuperação.
3. INC-015 a INC-018 completam fluxos, configurações, primeiro uso e acessibilidade.
4. INC-019 integra e valida tecnicamente. INC-020 é o único aceite humano final.

A ordem segue dependências, por isso a fundação de tarefas P1 precede algumas correções P0. Não há prazo estimado nem compromisso de publicação nesta sprint.
