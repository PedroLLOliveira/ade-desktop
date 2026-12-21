# Contratos da Tarefa Unificada (INC-003)

Documento de referência técnica para as entregas **INC-004** a **INC-010**, estabelecido na [INC-003](INC-003.md) sobre os contratos de proteção de rascunhos da [INC-002](INC-002.md).

## 1. Identidade e vínculos persistentes

### 1.1 `taskId` vs `session`
- **`session`** mantém a semântica original do núcleo: tentativas encadeadas via `previous` no mesmo `runtime` compartilham `session`; ao trocar de `runtime`, uma nova `session` é aberta e `run.previous` aponta para a tentativa anterior.
- **`taskId`** unifica toda a jornada da tarefa no mesmo workspace, independentemente de troca de runtime, continuação (`previous`), reprodução (`replayedFrom`), delegação (`parent`) ou execução de fluxo (`flow` / `step`).
- Resolução no núcleo (`crates/ade-core/src/jobs.rs` e `types.rs`):
  1. `Request.taskId` explícito (validado por `valid_id`) quando informado;
  2. `Origin.task_id` (ex.: propagado por `flowStart` / `advance`);
  3. `prev.effective_task_id()` (herdado de `previous` ou `replay`);
  4. `parent.effective_task_id()` (herdado de `parent`);
  5. fallback para `session`.
- Validação de fronteira de projeto: `enqueue` rejeita `previous` ou `parent` pertencentes a outro workspace; `flowStart` rejeita `sourceRun` de outro workspace.

### 1.2 Vínculos de fluxo (`crates/ade-core/src/flow.rs`)
- `Batch` persiste opcionalmente `taskId` e `sourceRun` no estado `flow:<id>` no SQLite (`state`).
- `flowStart` aceita `taskId` e `sourceRun` opcionais:
  - Quando `sourceRun` é informado, valida o workspace da execução de origem e herda `source.effective_task_id()`.
  - Em reexecução seletiva (`id` + `step`), herda `previous.taskId` e `previous.sourceRun`.
  - Cada etapa enfileirada por `advance()` recebe `Origin { flow, step, attempt, task_id }`.

### 1.3 Migração SQLite (`user_version = 2`)
- `crates/ade-core/src/schema.sql` e `Store::migrate()` em `crates/ade-core/src/store.rs`:
  - Adiciona coluna `task_id TEXT NOT NULL DEFAULT ''` em `runs` se ausente e cria índice `run_task(workspace, task_id, created DESC)`.
  - Atualiza o trigger `session_reopen` para reabrir `session_labels` arquivados considerando `session=NEW.session OR session=NEW.task_id`.
  - Executa backfill transacional (`IMMEDIATE`) em ordem cronológica (`created ASC, rowid ASC`) ligando `previous`, `replayedFrom`, `parent`, `flow` (`flow:*` em `state` ou corridas irmãs) e `session` ao `task_id` raiz, migrando títulos/fixações/arquivamento em `session_labels` para `(workspace, task_id)` via `INSERT OR IGNORE`.
  - Idempotente para bancos legados `user_version = 0` (estilo 0.2.0 sem `session_labels`) e `user_version = 1` (estilo 0.4.x).

---

## 2. Contratos de API do núcleo (`crates/ade-core/src/api.rs` e `history.rs`)

### 2.1 Ação `task`
Entrada: `{ "workspace": string, "id": string }` (ou `"taskId": string`). Aceita `taskId`, `run.id`, `run.session` ou `flow.id` pertencentes ao `workspace`.

Retorno JSON (`TaskContext` em `src/lib/types.ts`):
- `taskId`, `workspace`, `title`, `objective`, `pinned`, `archived`, `status`
- `activeRunId` (prioriza tentativa `waiting`, depois ativa, depois mais recente), `latestFlowId`, `latestIsolatedRunId`
- `sessions`: lista de IDs de sessão distintos associados à tarefa
- `agents`: `[{ agent, runtime, model, runs }]`
- `plan`: `{ runId, ts, steps }` a partir do último evento `kind = 'plan'`, ou `null`
- `flows`: lista de `TaskFlowSummary` (`id`, `specId`, `name`, `status`, `started`, `finished`, `cost`, `previous`, `taskId`, `sourceRun`, `error`, `steps`)
- `runs`: todas as tentativas da tarefa ordenadas de `created DESC, rowid DESC`
- `files`: alterações da `latestIsolatedRunId` (`[{ runId, path, kind, before, after }]`) e `fileCounts: Record<runId, number>` (nunca falha se artefatos tiverem expirado)
- `checks`: até 100 verificações mais recentes (`checks.json` de todas as tentativas, com `runId`) + `checksSummary: { total, passed, failed, uncertain }`
- `approvals`: aprovações de eventos (`permission`/`decision`) e etapas de fluxo aguardando aprovação (`flowApproval`)
- `comments`: comentários de revisão de todas as tentativas da tarefa (`[{ runId, path, version, line, text, ts }]`)
- `metrics`:
  - `durationMs`: soma de durações apenas das tentativas com `started` conhecido (`null` se nenhuma iniciou)
  - `tokens`: soma de tokens conhecidos (`null` se nenhuma informou)
  - `cost`: soma de custos conhecidos (`null` se nenhuma informou; `costKnownRuns` indica quantas informaram)
  - `toolCalls`, `attempts`, `pendingApprovals`, `startedRuns`

> **Regra de transparência:** métricas desconhecidas retornam `null` — nunca são estimadas ou substituídas por zero.

### 2.2 Ações atualizadas (`sessions`, `runs`, `sessionEdit`, `start`)
- `sessions`: particiona por `r.task_id` em vez de `r.session`, preservando todos os filtros (`inbox`, `waiting`, `active`, `failed`, `archived`, `pinned`), busca case-insensitive (`ade_lower`) e todos os campos existentes (`run`, `title`, `pinned`, `archived`, `total`, `active`), acrescentando `taskId`, `hasFlow`, `hasIsolated`, `waitingApprovals`, `cost`, `durationMs`.
- `runs`: aceita filtro opcional `taskId` além de `workspace`, `session` e `active`.
- `sessionEdit`: persiste rótulo/fixação/arquivamento na chave `(workspace, task_id)` e verifica execuções ativas em toda a tarefa.
- `start` / `compose`: aceita `taskId` opcional em `Request` mantendo compatibilidade estrita com `deny_unknown_fields`.

---

## 3. Contratos no frontend (`src/lib/types.ts`, `runs.ts`, `store.ts`)

### 3.1 Estado persistido por projeto (`Layout`)
Campos opcionais adicionados ao `Layout` (retrocompatíveis com bancos salvos antes da INC-003):
- `activeTask?: string` — identificador da tarefa ativa
- `taskSelections?: Record<string, string>` — última tentativa selecionada por `taskId` (limitado por `pruneRecord` a 60 entradas)
- `taskSections?: Record<string, TaskSection>` — aba ativa por `taskId` (`conversation | plan | execution | changes | checks | history`)
- `activeFlow?: string` — fluxo selecionado em `Flows`

### 3.2 Seleção ativa, contexto e navegação de ida e volta (`src/lib/store.ts`)
- `activeTaskId()` resolve a tarefa ativa com prioridade da tentativa selecionada (`taskIdOf(selected)`) sobre `layout.activeTask`.
- `loadTaskContext(taskId)` usa contador monotônico (`taskReqSeq`) e checagem de workspace/tarefa para impedir sobrescrita por respostas fora de ordem.
- `selectRun(id, open?, { taskId?, section?, pushHistory? })` e `selectTask(taskId, preferredRunId?, open?, options?)` atualizam seleção ativa e `taskSelections` preservando a proteção de rascunhos da INC-002.
- `openTaskReview(runId?)`, `openTaskFlow(flowId?)`, `openTaskRuns(taskId?, runId?, section?)`, `goBack()` e `goForward()` mantêm histórico de navegação (`navBack`/`navForward`, até 24 entradas), limpo em `activate()` e `closeWorkspace()`.
- `resolveReviewRun(runs, selectedRunId, activeTaskId)` em `src/lib/runs.ts` garante que a página `Revisão` priorize exclusivamente cópias isoladas da tarefa ativa sem misturar silenciosamente alterações de outra tarefa.

---

## 4. Orientações para INC-004 a INC-010

- **INC-004 (Continuar a partir da proposta isolada):**
  - Ao criar tentativa filha a partir de uma proposta isolada revisada, propagar `taskId: taskIdOf(sourceRun)` e `previous: sourceRun.id` (ou vínculo equivalente de pai/proposta) no `Request`, preservando a base e a tentativa anterior acessíveis em `task` (`runs`, `files`, `fileCounts`).
- **INC-005 (Identidade e ciclo de vida dos comentários):**
  - Manter `comments_for_runs` em `crates/ade-core/src/store.rs` e o contrato `TaskCommentItem` em `history.rs` (`task`) retornando os novos campos (`id`, `side`, `endLine`, `author`, `status`, `replies`, etc.) retrocompatíveis para a aba `Alterações` da tarefa.
- **INC-006 (Solicitar ajustes à IA pela revisão):**
  - Ao iniciar tentativa de correção a partir da `Revisão`, enviar `taskId` da proposta revisada e usar `openTaskRuns(taskId, newRun.id, 'conversation')` (ou `goBack`) para manter ida e volta fluida entre revisão e execução.
- **INC-007 (Iniciar fluxo a partir da conversa):**
  - Usar `flowStart` com `{ workspace, spec, taskId, sourceRun }` passando o `taskId` e o `run.id` da conversa de origem; o núcleo já vincula automaticamente o `Batch` e todas as etapas geradas à mesma tarefa e os expõe em `task.flows`.
- **INC-008 (Permitir ajustes durante a etapa):**
  - Na barra de ações da etapa (tanto em `Flows` quanto na aba `Execução` de `Runs`), usar `node.run` vinculado ao mesmo `taskId` e respeitar a navegação por `openTaskFlow` / `openTaskRuns` / `selectRun(..., { pushHistory: true })`.
- **INC-009 (Padronizar componentes e aparência):**
  - Os seletores e papéis acessíveis adicionados em `Runs.tsx` (`.task-tabs [role="tablist"]`, `[role="tab"]`, `.attempt-select`, `.task-card`, `.task-summary-grid`) e `Sessions.tsx` (`.session-item[data-task]`) devem preservar atributos ARIA e navegação por teclado (`ArrowLeft`/`ArrowRight`) ao receber os tokens visuais padronizados.
- **INC-010 (Organizar área de trabalho e navegação):**
  - `goBack`, `goForward`, `navBack`, `navForward`, `activeTask`, `taskSelections`, `taskSections` e `activeFlow` em `store.ts` e `Layout` já fornecem o histórico persistente por projeto e de ida/volta para ser exposto e ampliado na barra global e atalhos.
