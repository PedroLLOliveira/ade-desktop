import { composingText } from '../lib/shortcuts'
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  Check,
  ArrowLeft,
  ChevronRight,
  Circle,
  CircleDot,
  Columns2,
  Ellipsis,
  FileDiff,
  FlaskConical,
  GitMerge,
  Layers3,
  Maximize2,
  Minimize2,
  List,
  MessageSquare,
  PenLine,
  RefreshCw,
  RotateCcw,
  Send,
  TerminalSquare,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { call, describe } from '../lib/bridge'
import {
  buildLineRange,
  buildReviewAdjustRequest,
  commentAnchorsAtHunkLine,
  commentIncludesHunkLine,
  commentSendEligibility,
  countSelectedByPath,
  DEFAULT_REVIEW_ADJUST_PROMPT,
  extractDiffSnippet,
  formatCommentAnchor,
  formatCommentStatus,
  isCommentOutdated,
  lineTargetOf,
  pruneSelectedCommentIds,
  selectBatchPendingIds,
  summarizeComments,
  type LineRangeSelection,
  type LineTarget,
} from '../lib/comments'
import {
  anchoredCommentsForLine,
  anchoredCommentsForSplitRow,
  buildSplitRows,
  diffStats,
  isFileReviewed,
  type DiffViewMode,
} from '../lib/review'
import { isReviewableRun, resolveReviewRun, taskIdOf } from '../lib/runs'
import {
  basename,
  checkProposal,
  continueFromProposal,
  editTab,
  fail,
  get,
  goBack,
  keyOf,
  layout,
  loadTaskContext,
  message,
  navigate,
  openFile,
  openTaskRuns,
  refreshGit,
  requestText,
  selectRun,
  set,
  short,
  startReviewAdjustments,
  timestamp,
  updateRun,
  toggleMaximized,
  useApp,
} from '../lib/store'
import type {
  ChangedFile,
  CheckResult,
  Comment,
  CommentSide,
  Composed,
  Details,
  FileDiff as Diff,
  HunkLine,
  ProposalCheck,
  ProposalConflictPolicy,
  Review as Preview,
  Run,
  Tab,
  TaskRequest,
} from '../lib/types'
import { ProposalDecisionDialog } from './ProposalDialog'
import { ReviewDiffDialog } from './ReviewDiffDialog'
import { ReviewCode, useReviewSyntax, type ReviewSyntax } from './ReviewSyntax'
import { ReviewAdjustDialog, type ExcludedCommentsBreakdown } from './ReviewAdjustDialog'
import { Button, Dialog, Empty, Field, FileIcon, IconButton, PageTitle, Select, Spinner } from './common'
import { WebPreview } from './WebPreview'
import { SavedEvidence } from './WebEvidence'

const hasMarkers = (text: string) => /^(?:<<<<<<<|>>>>>>>|\|\|\|\|\|\|\||=======)(?: |$)/m.test(text)

function ReviewOptions({ scope, children }: { scope: string; children: ReactNode }) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  return (
    <>
      <Button
        icon={Ellipsis}
        aria-label={'Mais opções ' + scope}
        popoverTarget={id}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          if (!panel.current) return
          panel.current.style.setProperty('--review-options-top', rect.bottom + 4 + 'px')
          panel.current.style.right = Math.max(8, window.innerWidth - rect.right) + 'px'
        }}
      >
        Mais opções
      </Button>
      <div
        id={id}
        ref={panel}
        popover="auto"
        className="review-options"
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) {
            event.currentTarget.hidePopover()
          }
        }}
      >
        {children}
      </div>
    </>
  )
}

export function SaveConflict() {
  const data = useApp((s) => s.draftConflict)!
  const [text, change] = useState(data.merged)
  const close = () => set({ draftConflict: undefined })
  return (
    <Dialog
      title={'Conciliar ' + basename(data.tab.path)}
      wide
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Cancelar</Button>
          <Button
            className="primary"
            onClick={() => {
              if (data.conflict && hasMarkers(text)) {
                fail('Resolva os marcadores de conflito primeiro.')
                return
              }
              editTab(data.tab.id, {
                base: data.disk.content,
                hash: data.disk.hash,
                content: text,
                external: false,
              })
              close()
              message('Resultado enviado ao editor. Revise e salve quando estiver pronto.')
            }}
          >
            Voltar ao editor com o resultado
          </Button>
        </>
      }
    >
      {data.conflict && (
        <div className="notice">
          <TriangleAlert size={15} />
          Há alterações concorrentes no mesmo trecho. Resolva os marcadores antes de salvar.
        </div>
      )}
      <Versions base={data.tab.base} current={data.disk.content} proposed={data.tab.content} />
      <Field label="Resultado editável">
        <textarea className="code-input" rows={13} value={text} onChange={(e) => change(e.target.value)} />
      </Field>
    </Dialog>
  )
}
export function Versions({
  base,
  current,
  proposed,
}: {
  base: string | null
  current: string | null
  proposed: string
}) {
  const element = useRef<HTMLDivElement>(null)
  const { line, columns } = useMemo(() => {
    const versions = [base, current, proposed].map((v) => (v ?? 'Arquivo ausente').split('\n'))
    const max = Math.max(...versions.map((v) => v.length))
    let line = 0
    while (line < max && versions.every((v) => v[line] === versions[0][line])) line++
    line = Math.min(line, max - 1)
    return {
      line,
      columns: versions.map((lines) => {
        const index = Math.min(line, lines.length - 1)
        return {
          start: lines.slice(0, index).join('\n'),
          mark: lines[index],
          end: lines.slice(index + 1).join('\n'),
        }
      }),
    }
  }, [base, current, proposed])
  useLayoutEffect(() => {
    let timer = 0
    const center = () => {
      if (!element.current?.closest('dialog')?.open) {
        timer = requestAnimationFrame(center)
        return
      }
      element.current?.querySelectorAll('pre').forEach((p) => {
        const mark = p.querySelector('mark')
        if (mark)
          p.scrollTop =
            mark.getBoundingClientRect().top -
            p.getBoundingClientRect().top +
            p.scrollTop -
            p.clientHeight * 0.35
      })
      const area = element.current?.parentElement?.querySelector('textarea')
      if (area)
        area.scrollTop = line * parseFloat(getComputedStyle(area).lineHeight) - area.clientHeight * 0.35
    }
    timer = requestAnimationFrame(center)
    return () => cancelAnimationFrame(timer)
  }, [line])
  return (
    <div className="versions" ref={element}>
      {columns.map(({ start, mark, end }, i) => (
        <div key={i}>
          <h3>
            {['Base', 'Atual', 'Proposta'][i]} <small>· L{line + 1}</small>
          </h3>
          <pre className="scroll">
            {start && start + '\n'}
            <mark>{mark || ' '}</mark>
            {end && '\n' + end}
          </pre>
        </div>
      ))}
    </div>
  )
}
type Selection = {
  id: string
  path: string
  version: string
  hunks: number[]
  buffer?: string
  bufferHash?: string
  resolution?: string
}
type CommentFilter = 'all' | 'open' | 'resolved' | 'pending' | 'sent'

interface CommentRequestInput {
  scope: 'file' | 'line' | 'range'
  side?: CommentSide | null
  line?: number | null
  endLine?: number | null
}

interface ReviewCommentDraft {
  target: CommentRequestInput
  text: string
  visibility: '' | 'batch' | 'private'
  path: string
  version: string
  focus: boolean
}

const commentDestinations = [
  { id: 'batch', name: 'Enviar à IA' },
  { id: 'private', name: 'Só para mim' },
]

function InlineReviewEditor({
  draft,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  draft: ReviewCommentDraft
  saving: boolean
  onChange: (draft: ReviewCommentDraft) => void
  onSave: () => void
  onCancel: () => void
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!draft.focus) return
    input.current?.focus({ preventScroll: true })
    const frame = requestAnimationFrame(() => {
      const form = input.current?.form
      const area = form?.closest('.diff-scroll')
      if (!form || !area) return
      const top = area.getBoundingClientRect().top
      const bounds = form.getBoundingClientRect()
      const overflow = bounds.bottom - top - area.clientHeight
      area.scrollTop += overflow > 0 ? Math.ceil(overflow) : Math.min(0, bounds.top - top)
    })
    return () => cancelAnimationFrame(frame)
  }, [draft.focus, draft.target])
  const label = formatCommentAnchor({
    scope: draft.target.scope,
    side: draft.target.side ?? null,
    line: draft.target.line ?? null,
    endLine: draft.target.endLine ?? null,
  })
  return (
    <form
      className="review-inline-form stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (!saving && draft.text.trim()) onSave()
      }}
      onKeyDown={(event) => {
        if (!composingText(event.nativeEvent) && event.key === 'Escape' && !saving) {
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <Field label={'Comentar ' + label}>
        <textarea
          ref={input}
          rows={2}
          value={draft.text}
          onChange={(event) => onChange({ ...draft, text: event.target.value })}
        />
      </Field>
      <div className="row wrap">
        <Select
          label="Destino do comentário"
          value={draft.visibility}
          options={commentDestinations}
          onChange={(visibility) =>
            onChange({ ...draft, visibility: visibility === 'private' ? 'private' : 'batch' })
          }
        />
        <div className="grow" />
        <Button disabled={saving} onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" className="primary" busy={saving} disabled={!draft.text.trim()}>
          Guardar comentário
        </Button>
      </div>
    </form>
  )
}

function isRowInRange(line: HunkLine, selection: LineRangeSelection | null): boolean {
  if (!selection) return false
  const n = selection.side === 'old' ? line.old : line.new
  if (n == null) return false
  if (selection.side === 'old' && line.kind === '+') return false
  if (selection.side === 'new' && line.kind === '-') return false
  const end = selection.endLine ?? selection.line
  return n >= selection.line && n <= end
}

function CommentCard({
  comment: c,
  diffVersion,
  selected,
  run,
  inline = false,
  onToggleSelect,
  onReply,
  onEdit,
  onToggleResolution,
  onChangeVisibility,
}: {
  comment: Comment
  diffVersion: string
  selected: boolean
  run: Run
  inline?: boolean
  onToggleSelect: (id: string, checked: boolean) => void
  onReply: (c: Comment) => void
  onEdit: (c: Comment) => void
  onToggleResolution: (c: Comment) => void
  onChangeVisibility?: (c: Comment, visibility: 'batch' | 'private' | 'manual') => void
}) {
  const anchor = formatCommentAnchor(c)
  const outdated = isCommentOutdated(c, diffVersion)
  const { deliveryLabel, resolutionLabel } = formatCommentStatus(c)
  const eligibility = commentSendEligibility(c, diffVersion)
  return (
    <article
      className={
        'comment-card' +
        (inline ? ' is-inline' : '') +
        (c.resolution === 'resolved' ? ' is-resolved' : '') +
        (selected ? ' is-selected' : '')
      }
      data-comment-id={c.id}
      data-scope={c.scope}
      data-side={c.side ?? 'unknown'}
      data-resolution={c.resolution}
      data-delivery={c.delivery}
    >
      <div className="comment-meta row wrap">
        <label
          className="comment-select row"
          title={eligibility.reason || 'Incluir comentário no envio à IA'}
        >
          <input
            type="checkbox"
            checked={selected}
            disabled={!eligibility.eligible}
            aria-label={'Selecionar comentário ' + anchor}
            onChange={(e) => onToggleSelect(c.id, e.target.checked)}
          />
          <span>Incluir no ajuste</span>
        </label>
        <span
          className={
            'comment-badge ' +
            (c.side === 'old' ? 'side-old' : c.side === 'new' ? 'side-new' : 'side-unknown')
          }
        >
          {anchor}
        </span>
        {c.visibility === 'private' && <span className="comment-badge">Só para mim</span>}
        {c.legacy && c.side == null && <span className="comment-badge">Legado</span>}
        <span className="comment-author">{c.author}</span>
        <small className="muted">
          v.{short(c.version)}
          {outdated ? ' · Versão anterior' : ''}
        </small>
        {outdated && <span className="comment-badge outdated">Versão anterior</span>}
        <span className={'comment-badge ' + (c.resolution === 'resolved' ? 'resolved' : 'open')}>
          {resolutionLabel}
        </span>
        <span className={'comment-badge ' + (c.delivery === 'sent' ? 'sent' : 'pending')}>
          {deliveryLabel}
        </span>
        {c.inFlightRunId && (
          <span className="comment-badge inflight">Enviando #{short(c.inFlightRunId)}</span>
        )}
        {c.sentRunId && (
          <Button
            className="small flat"
            onClick={() => openTaskRuns(taskIdOf(run), c.sentRunId!, 'conversation')}
          >
            Tentativa #{short(c.sentRunId)}
          </Button>
        )}
        <small className="muted">
          {timestamp(c.ts)}
          {c.updatedAt ? ' (editado)' : ''}
        </small>
      </div>
      {!inline && c.snippet && <pre className="comment-snippet">{c.snippet}</pre>}
      <p className="comment-body">{c.text}</p>
      <div className="comment-actions row wrap">
        {onChangeVisibility && c.delivery === 'pending' && !c.inFlightRunId && (
          <Select
            label="Destino do comentário"
            value={c.visibility || ''}
            empty="Seleção manual"
            options={commentDestinations}
            onChange={(value) => {
              onChangeVisibility(c, value === 'batch' || value === 'private' ? value : 'manual')
            }}
          />
        )}
        <Button className="small" icon={MessageSquare} onClick={() => onReply(c)}>
          Responder
        </Button>
        <Button className="small" icon={PenLine} onClick={() => onEdit(c)}>
          Editar
        </Button>
        <Button
          className="small"
          icon={c.resolution === 'resolved' ? RotateCcw : Check}
          onClick={() => onToggleResolution(c)}
        >
          {c.resolution === 'resolved' ? 'Reabrir' : 'Resolver'}
        </Button>
      </div>
      {!!c.replies.length && (
        <ul className="comment-replies">
          {c.replies.map((reply) => (
            <li key={reply.id} className="comment-reply">
              <div className="row wrap">
                <b>{reply.author}</b>
                <small className="muted">{timestamp(reply.ts)}</small>
              </div>
              <p>{reply.text}</p>
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}

function HunkHeader({
  hunkId,
  start,
  accepted,
  readOnly,
  style,
  measureRef,
  dataIndex,
  onToggle,
}: {
  hunkId: number
  start: number
  accepted: boolean
  readOnly: boolean
  style: React.CSSProperties
  measureRef?: (el: HTMLElement | null) => void
  dataIndex?: number
  onToggle: (accepted: boolean) => void
}) {
  return (
    <div
      ref={measureRef}
      data-index={dataIndex}
      className={'hunk-head' + (accepted ? '' : ' hunk-rejected')}
      style={style}
    >
      <label className="row hunk-check">
        <input
          type="checkbox"
          checked={accepted}
          disabled={readOnly}
          aria-label={'Incluir trecho ' + (hunkId + 1)}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span>
          Trecho {hunkId + 1} · linha {start}
        </span>
      </label>
      <div className="grow" />
      {!readOnly && (
        <Button
          className="small flat"
          aria-pressed={accepted}
          title={accepted ? 'Rejeitar este trecho' : 'Aceitar este trecho'}
          onClick={() => onToggle(!accepted)}
        >
          {accepted ? 'Aceito' : 'Rejeitado'}
        </Button>
      )}
    </div>
  )
}

function InlineCommentRow({
  side,
  index,
  style,
  measureRef,
  children,
}: {
  side: CommentSide
  index: number
  style: React.CSSProperties
  measureRef: (node: HTMLDivElement | null) => void
  children: ReactNode
}) {
  return (
    <div
      ref={measureRef}
      data-index={index}
      className={'inline-comment-row review-inline-draft review-inline-' + side}
      style={style}
    >
      {children}
    </div>
  )
}

interface DiffViewProps {
  run: Run
  diff: Diff
  chosen: number[]
  choose: (h: number[]) => void
  readOnly?: boolean
  selection: LineRangeSelection | null
  syntax?: ReviewSyntax
  rowHeight: number
  draft?: LineRangeSelection
  draftEditor?: ReactNode
  lineSelection: (target: LineTarget) => ButtonHTMLAttributes<HTMLButtonElement>
  comment: (input: CommentRequestInput) => void
  selectedIds: string[]
  inFlightMap: Map<string, string>
  onToggleCommentSelect: (id: string, checked: boolean) => void
  onReplyComment: (c: Comment) => void
  onEditComment: (c: Comment) => void
  onToggleResolution: (c: Comment) => void
}

function DiffRows({
  run,
  diff,
  chosen,
  choose,
  readOnly = false,
  selection,
  syntax,
  rowHeight,
  draft,
  draftEditor,
  lineSelection,
  comment,
  selectedIds,
  inFlightMap,
  onToggleCommentSelect,
  onReplyComment,
  onEditComment,
  onToggleResolution,
}: DiffViewProps) {
  const scroll = useRef<HTMLDivElement>(null)
  const hydrated = useMemo(
    () =>
      diff.comments.map((c) => ({
        ...c,
        inFlightRunId: c.inFlightRunId || inFlightMap.get(c.id) || null,
      })),
    [diff.comments, inFlightMap],
  )
  const rows = useMemo(() => {
    const out: Array<
      | { type: 'hunk'; id: number; start: number }
      | { type: 'line'; id: number; line: HunkLine }
      | { type: 'comment'; id: number; item: Comment }
      | { type: 'draft'; id: number }
    > = []
    for (const h of diff.hunks) {
      out.push({ type: 'hunk', id: h.id, start: h.start })
      for (const line of h.lines) {
        out.push({ type: 'line', id: h.id, line })
        if (draft && line[draft.side] === draft.endLine) out.push({ type: 'draft', id: h.id })
        if (!readOnly && hydrated.length) {
          for (const item of anchoredCommentsForLine(hydrated, line, diff.version)) {
            out.push({ type: 'comment', id: h.id, item })
          }
        }
      }
    }
    return out
  }, [diff.hunks, diff.version, hydrated, readOnly, draft])
  const hasInlineComments = rows.some((r) => r.type === 'comment' || r.type === 'draft')
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) =>
      rows[index]?.type === 'draft' ? 175 : rows[index]?.type === 'comment' ? 120 : rowHeight,
    getItemKey: (index) => {
      const row = rows[index]
      if (row.type === 'comment') return 'comment-' + row.item.id
      if (row.type === 'draft') return 'draft'
      if (row.type === 'hunk') return 'hunk-' + row.id
      return `line-${row.id}-${row.line.old}-${row.line.new}`
    },
    overscan: 15,
  })
  useLayoutEffect(() => virtual.measure(), [rowHeight, virtual])
  return (
    <div className="diff-scroll scroll" ref={scroll}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map((item) => {
          const row = rows[item.index]
          const style: React.CSSProperties = { transform: 'translateY(' + item.start + 'px)' }
          if (row.type === 'hunk') {
            const accepted = chosen.includes(row.id)
            return (
              <HunkHeader
                key={'hunk-' + row.id}
                hunkId={row.id}
                start={row.start}
                accepted={accepted}
                readOnly={readOnly}
                style={style}
                measureRef={hasInlineComments ? virtual.measureElement : undefined}
                dataIndex={item.index}
                onToggle={(next) =>
                  choose(
                    next
                      ? chosen.includes(row.id)
                        ? chosen
                        : [...chosen, row.id]
                      : chosen.filter((n) => n !== row.id),
                  )
                }
              />
            )
          }
          if (row.type === 'draft' && draft) {
            return (
              <InlineCommentRow
                key="draft"
                side={draft.side}
                index={item.index}
                style={style}
                measureRef={virtual.measureElement}
              >
                {draftEditor}
              </InlineCommentRow>
            )
          }
          if (row.type === 'comment') {
            return (
              <div
                key={'comment-' + row.item.id}
                ref={virtual.measureElement}
                data-index={item.index}
                className="inline-comment-row"
                style={style}
              >
                <CommentCard
                  comment={row.item}
                  diffVersion={diff.version}
                  selected={selectedIds.includes(row.item.id)}
                  run={run}
                  inline
                  onToggleSelect={onToggleCommentSelect}
                  onReply={onReplyComment}
                  onEdit={onEditComment}
                  onToggleResolution={onToggleResolution}
                />
              </div>
            )
          }
          if (row.type === 'draft') return null
          const line = row.line
          const quickTarget = lineTargetOf(line)
          const selected = isRowInRange(line, selection)
          const accepted = readOnly || chosen.includes(row.id)
          const anchoredCount = hydrated.filter((c) =>
            commentAnchorsAtHunkLine(c, line, diff.version),
          ).length
          const coveredByRange = hydrated.some(
            (c) => c.scope === 'range' && commentIncludesHunkLine(c, line, diff.version),
          )
          return (
            <div
              key={item.index}
              ref={hasInlineComments ? virtual.measureElement : undefined}
              data-index={item.index}
              className={
                'diff-row ' +
                (line.kind === '+' ? 'plus' : line.kind === '-' ? 'minus' : '') +
                (!accepted ? ' hunk-rejected' : '') +
                (selected ? ' selected-range' : '') +
                (coveredByRange ? ' has-range-comment' : '')
              }
              style={style}
            >
              {line.old != null ? (
                <button
                  type="button"
                  className="diff-line-btn"
                  data-side="old"
                  data-line={line.old}
                  aria-label={'Selecionar linha anterior ' + line.old}
                  title={'Selecionar Anterior · L' + line.old}
                  {...lineSelection({ side: 'old', line: line.old, text: line.text })}
                >
                  {line.old}
                </button>
              ) : (
                <span aria-hidden="true" />
              )}
              {line.new != null ? (
                <button
                  type="button"
                  className="diff-line-btn"
                  data-side="new"
                  data-line={line.new}
                  aria-label={'Selecionar linha da proposta ' + line.new}
                  title={'Selecionar Proposta · L' + line.new}
                  {...lineSelection({ side: 'new', line: line.new, text: line.text })}
                >
                  {line.new}
                </button>
              ) : (
                <span aria-hidden="true" />
              )}
              <b>{line.kind}</b>
              <ReviewCode line={line} syntax={syntax} side={line.kind === '-' ? 'old' : 'new'} />
              {anchoredCount > 0 && (
                <span className="diff-row-badge" title={anchoredCount + ' comentário(s) nesta linha'}>
                  {anchoredCount}
                </span>
              )}
              {!readOnly && selection?.scope !== 'range' && quickTarget && (
                <IconButton
                  title={
                    'Comentar ' +
                    (quickTarget.side === 'old' ? 'Anterior' : 'Proposta') +
                    ' · L' +
                    quickTarget.line
                  }
                  size={14}
                  icon={MessageSquare}
                  onClick={() =>
                    comment({
                      scope: 'line',
                      side: quickTarget.side,
                      line: quickTarget.line,
                    })
                  }
                />
              )}
            </div>
          )
        })}
        {!rows.length && <small>Arquivo vazio</small>}
      </div>
    </div>
  )
}

function SplitDiffRows({
  run,
  diff,
  chosen,
  choose,
  readOnly = false,
  selection,
  syntax,
  rowHeight,
  draft,
  draftEditor,
  lineSelection,
  comment,
  selectedIds,
  inFlightMap,
  onToggleCommentSelect,
  onReplyComment,
  onEditComment,
  onToggleResolution,
}: DiffViewProps) {
  const scroll = useRef<HTMLDivElement>(null)
  const hydrated = useMemo(
    () =>
      diff.comments.map((c) => ({
        ...c,
        inFlightRunId: c.inFlightRunId || inFlightMap.get(c.id) || null,
      })),
    [diff.comments, inFlightMap],
  )
  const rows = useMemo(() => {
    const split = buildSplitRows(diff.hunks)
    const out: Array<
      | { type: 'hunk'; id: number; start: number }
      | { type: 'pair'; id: number; left: HunkLine | null; right: HunkLine | null }
      | { type: 'comment'; id: number; item: Comment }
      | { type: 'draft'; id: number }
    > = []
    for (const entry of split) {
      if (entry.kind === 'hunk') {
        out.push({ type: 'hunk', id: entry.hunkId, start: entry.start })
      } else {
        out.push({ type: 'pair', id: entry.hunkId, left: entry.left, right: entry.right })
        if (draft && (draft.side === 'old' ? entry.left?.old : entry.right?.new) === draft.endLine) {
          out.push({ type: 'draft', id: entry.hunkId })
        }
        if (!readOnly && hydrated.length) {
          for (const item of anchoredCommentsForSplitRow(hydrated, entry.left, entry.right, diff.version)) {
            out.push({ type: 'comment', id: entry.hunkId, item })
          }
        }
      }
    }
    return out
  }, [diff.hunks, diff.version, hydrated, readOnly, draft])
  const hasInlineComments = rows.some((r) => r.type === 'comment' || r.type === 'draft')
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) =>
      rows[index]?.type === 'draft' ? 175 : rows[index]?.type === 'comment' ? 120 : rowHeight,
    getItemKey: (index) => {
      const row = rows[index]
      if (row.type === 'comment') return 'comment-' + row.item.id
      if (row.type === 'draft') return 'draft'
      if (row.type === 'hunk') return 'hunk-' + row.id
      return `pair-${row.id}-${row.left?.old}-${row.right?.new}`
    },
    overscan: 15,
  })
  useLayoutEffect(() => virtual.measure(), [rowHeight, virtual])
  return (
    <div className="diff-scroll diff-split scroll" ref={scroll}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map((item) => {
          const row = rows[item.index]
          const style: React.CSSProperties = { transform: 'translateY(' + item.start + 'px)' }
          if (row.type === 'hunk') {
            const accepted = chosen.includes(row.id)
            return (
              <HunkHeader
                key={'hunk-' + row.id}
                hunkId={row.id}
                start={row.start}
                accepted={accepted}
                readOnly={readOnly}
                style={style}
                measureRef={hasInlineComments ? virtual.measureElement : undefined}
                dataIndex={item.index}
                onToggle={(next) =>
                  choose(
                    next
                      ? chosen.includes(row.id)
                        ? chosen
                        : [...chosen, row.id]
                      : chosen.filter((n) => n !== row.id),
                  )
                }
              />
            )
          }
          if (row.type === 'draft' && draft) {
            return (
              <InlineCommentRow
                key="draft"
                side={draft.side}
                index={item.index}
                style={style}
                measureRef={virtual.measureElement}
              >
                {draftEditor}
              </InlineCommentRow>
            )
          }
          if (row.type === 'comment') {
            return (
              <div
                key={'comment-' + row.item.id}
                ref={virtual.measureElement}
                data-index={item.index}
                className="inline-comment-row"
                style={style}
              >
                <CommentCard
                  comment={row.item}
                  diffVersion={diff.version}
                  selected={selectedIds.includes(row.item.id)}
                  run={run}
                  inline
                  onToggleSelect={onToggleCommentSelect}
                  onReply={onReplyComment}
                  onEdit={onEditComment}
                  onToggleResolution={onToggleResolution}
                />
              </div>
            )
          }
          if (row.type === 'draft') return null
          const accepted = readOnly || chosen.includes(row.id)
          const left = row.left
          const right = row.right
          const leftSelected = left ? isRowInRange(left, selection) && selection?.side === 'old' : false
          const rightSelected = right ? isRowInRange(right, selection) && selection?.side === 'new' : false
          return (
            <div
              key={item.index}
              ref={hasInlineComments ? virtual.measureElement : undefined}
              data-index={item.index}
              className={'diff-split-row' + (!accepted ? ' hunk-rejected' : '')}
              style={style}
            >
              <div
                className={
                  'diff-split-cell ' +
                  (left?.kind === '-' ? 'minus' : '') +
                  (leftSelected ? ' selected-range' : '')
                }
              >
                {left?.old != null ? (
                  <button
                    type="button"
                    className="diff-line-btn"
                    data-side="old"
                    data-line={left.old}
                    aria-label={'Selecionar linha anterior ' + left.old}
                    {...lineSelection({ side: 'old', line: left.old, text: left.text })}
                  >
                    {left.old}
                  </button>
                ) : (
                  <span className="diff-line-empty" aria-hidden="true" />
                )}
                <b>{left?.kind === '-' ? '-' : ' '}</b>
                {left ? <ReviewCode line={left} syntax={syntax} side="old" /> : <code />}
                {!readOnly && selection?.scope !== 'range' && left?.old != null && (
                  <IconButton
                    title={'Comentar Anterior · L' + left.old}
                    size={13}
                    icon={MessageSquare}
                    onClick={() => comment({ scope: 'line', side: 'old', line: left.old! })}
                  />
                )}
              </div>
              <div
                className={
                  'diff-split-cell ' +
                  (right?.kind === '+' ? 'plus' : '') +
                  (rightSelected ? ' selected-range' : '')
                }
              >
                {right?.new != null ? (
                  <button
                    type="button"
                    className="diff-line-btn"
                    data-side="new"
                    data-line={right.new}
                    aria-label={'Selecionar linha da proposta ' + right.new}
                    {...lineSelection({ side: 'new', line: right.new, text: right.text })}
                  >
                    {right.new}
                  </button>
                ) : (
                  <span className="diff-line-empty" aria-hidden="true" />
                )}
                <b>{right?.kind === '+' ? '+' : ' '}</b>
                {right ? <ReviewCode line={right} syntax={syntax} side="new" /> : <code />}
                {!readOnly && selection?.scope !== 'range' && right?.new != null && (
                  <IconButton
                    title={'Comentar Proposta · L' + right.new}
                    size={13}
                    icon={MessageSquare}
                    onClick={() => comment({ scope: 'line', side: 'new', line: right.new! })}
                  />
                )}
              </div>
            </div>
          )
        })}
        {!rows.length && <small>Arquivo vazio</small>}
      </div>
    </div>
  )
}
function Apply({
  selection,
  initial,
  tab,
  run,
  close,
  complete,
}: {
  selection: Selection
  initial: Preview
  tab?: Tab
  run: Run
  close: () => void
  complete: () => void
}) {
  const [edited, edit] = useState(initial.merged)
  const [result, update] = useState(initial)
  const [proposal, change] = useState(selection)
  const [busy, working] = useState(false)
  const changed = edited !== result.merged || result.conflict
  async function apply() {
    working(true)
    try {
      const current = get().tabs.find((t) => t.id === keyOf({ root: run.root, path: selection.path }))
      if (current?.content !== tab?.content || current?.hash !== tab?.hash)
        throw Error('O editor mudou. Reabra a revisão.')
      if (changed) {
        if (hasMarkers(edited)) throw Error('Resolva os marcadores de conflito primeiro.')
        const next = { ...proposal, resolution: edited }
        update(await call<Preview>('review', next))
        change(next)
        return
      }
      const saved = await call<Preview>('apply', { ...proposal, token: result.token })
      if (tab) {
        if (saved.delete) set({ tabs: get().tabs.filter((t) => t.id !== tab.id) })
        else
          editTab(
            tab.id,
            saved.bufferOnly
              ? { content: saved.merged }
              : { content: saved.merged, base: saved.merged, hash: saved.hash!, external: false },
          )
      }
      message(
        saved.bufferOnly
          ? 'Alteração incorporada ao buffer. Revise e salve no editor.'
          : 'Alteração aplicada ao projeto.',
      )
      if (saved.bufferOnly && tab) await openFile(tab)
      complete()
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <Dialog
      title={'Aplicar em ' + selection.path}
      wide
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Cancelar</Button>
          <Button
            icon={Check}
            className={result.delete ? 'danger' : 'primary'}
            disabled={busy}
            onClick={() => void apply()}
          >
            {changed
              ? 'Conferir resolução'
              : result.delete
                ? 'Confirmar exclusão'
                : result.bufferOnly
                  ? 'Incorporar ao editor'
                  : 'Aprovar e gravar'}
          </Button>
        </>
      }
    >
      {result.conflict && (
        <div className="notice" role="alert">
          <TriangleAlert size={16} aria-hidden="true" />
          Conflito entre a versão atual e a proposta. Edite o resultado e confira a resolução.
        </div>
      )}
      {result.bufferOnly && (
        <div className="notice" role="status">
          Há alterações sem salvar. O resultado será enviado ao buffer do editor.
        </div>
      )}
      <p className="apply-summary">
        {result.delete
          ? 'Excluir arquivo'
          : result.bufferOnly
            ? 'Atualizar apenas o editor'
            : result.current == null
              ? 'Criar arquivo'
              : 'Alterar arquivo'}
        {selection.hunks.length ? ` · ${selection.hunks.length} trecho(s) selecionado(s)` : ''}
      </p>
      {result.conflict ? (
        <Versions base={result.base} current={result.current} proposed={result.proposed} />
      ) : (
        <details>
          <summary>Ver versões do arquivo</summary>
          <Versions base={result.base} current={result.current} proposed={result.proposed} />
        </details>
      )}
      <Field
        label={
          result.delete
            ? 'O arquivo será excluído'
            : run.deliveryManaged
              ? 'Resultado verificado'
              : 'Resultado editável'
        }
      >
        <textarea
          className="code-input"
          rows={11}
          value={edited}
          readOnly={run.deliveryManaged}
          onChange={(e) => edit(e.target.value)}
        />
      </Field>
      <small>Versão da aprovação · {short(result.token)}</small>
    </Dialog>
  )
}
export function Verification({ run }: { run: Run }) {
  const [command, change] = useState('')
  const [busy, working] = useState(false)
  const [offset, selectCheck] = useState(0)
  const [revision, reload] = useState(0)
  const [page, show] = useState<{ count: number; check: CheckResult | null }>()
  const last = page?.check
  const local = useApp(
    (s) => s.config?.environments.find((env) => env.id === run.environment)?.kind === 'local',
  )
  const remote = useApp((s) =>
    ['ssh', 'wsl', 'devcontainer', 'extension'].includes(
      s.config?.environments.find((env) => env.id === run.environment)?.kind || '',
    ),
  )
  useEffect(() => {
    let mounted = true
    void call<{ count: number; check: CheckResult | null }>('checks', { id: run.id, offset })
      .then((value) => {
        if (mounted) show(value)
      })
      .catch(fail)
    return () => {
      mounted = false
    }
  }, [run.id, offset, revision])
  const refresh = () => {
    selectCheck(0)
    reload((n) => n + 1)
  }
  async function verify() {
    if (busy || !command.trim()) return
    working(true)
    try {
      await call<CheckResult>('verify', { id: run.id, command })
      refresh()
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <div className="checks">
      <div className="row">
        <TerminalSquare size={16} aria-hidden="true" />
        <input
          aria-label="Comando de teste na cópia"
          value={command}
          placeholder="Comando de teste na cópia, ex. npm test"
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (!composingText(e.nativeEvent) && e.key === 'Enter' && command && !busy) void verify()
          }}
        />
        <Button icon={FlaskConical} disabled={busy || !command.trim()} onClick={() => void verify()}>
          {busy ? 'Executando…' : 'Verificar'}
        </Button>
      </div>
      {local && ['completed', 'failed'].includes(run.status) && (
        <WebPreview run={run} onVerified={refresh} />
      )}
      {last && (
        <details open>
          <summary className={last.code === 0 ? 'positive' : 'negative'} title={last.command}>
            {last.uncertain ? 'Resultado incerto' : 'Saída ' + last.code} · {last.duration} ms ·{' '}
            {timestamp(last.started)} · {last.command}
          </summary>
          {page.count > 1 && (
            <div className="row">
              <Button
                className="small flat"
                disabled={busy || offset + 1 >= page.count}
                onClick={() => selectCheck(offset + 1)}
              >
                Anterior
              </Button>
              <small>
                Verificação {page.count - offset} de {page.count}
              </small>
              <Button
                className="small flat"
                disabled={busy || !offset}
                onClick={() => selectCheck(offset - 1)}
              >
                Próxima
              </Button>
            </div>
          )}
          {last.web && (
            <p className="text-preview">
              {last.web.url} · HTTP {last.web.status ?? 'indisponível'} · pasta {last.web.folder} · raiz{' '}
              {last.web.root + 1} · tentativa {short(last.web.attempt)}
              {last.web.base && ' · base ' + short(last.web.base)}
            </p>
          )}
          {(last.uncertain || (remote && last.code !== 0)) && (
            <p className="notice">
              Se houve uma desconexão, confira os efeitos no destino antes de executar novamente. A ADE não
              repete verificações automaticamente.
            </p>
          )}
          <pre className="scroll">{last.stdout + last.stderr}</pre>
          {last.web?.capture && (
            <details>
              <summary>Ver evidência capturada</summary>
              <SavedEvidence
                key={last.web.capture}
                workspace={run.workspace}
                selection={{ run: run.id, capture: last.web.capture, items: [] }}
                run={run}
              />
            </details>
          )}
        </details>
      )}
    </div>
  )
}
type DeliveryStatus = {
  error: string | null
  checks: { command: string; attempt: string | null; state: string; result: CheckResult | null }[]
}

function DeliveryVerification({ status, run }: { status?: DeliveryStatus; run: Run }) {
  return (
    <section className="stack">
      <h3>Verificação da entrega · {short(run.deliveryVersion)}</h3>
      <small className={status?.error ? 'negative' : undefined}>
        {status?.error || (status ? 'Verificações obrigatórias concluídas' : 'Consultando verificações…')}
      </small>
      {status?.checks.map(({ command, attempt, result }, index) => (
        <details key={attempt || index}>
          <summary>
            {command} ·{' '}
            {result?.delivery?.state === 'passed'
              ? 'Passou'
              : result?.delivery?.state === 'cancelled'
                ? 'Cancelada'
                : result
                  ? 'Falhou'
                  : 'Sem resultado'}
          </summary>
          {attempt && (
            <Button className="flat small" onClick={() => selectRun(attempt, true)}>
              Tentativa de verificação {short(attempt)}
            </Button>
          )}
          {result && (
            <>
              <small>
                Saída {result.code} · {timestamp(result.started)} · Evidência {short(result.operation)}
              </small>
              <pre className="scroll">{result.stdout + result.stderr}</pre>
              {result.browser && (
                <div className="stack">
                  <small>
                    {result.browser.capture.url} · HTTP {result.browser.capture.status} ·{' '}
                    {timestamp(result.browser.captured)} · {result.browser.capture.browser}
                  </small>
                  <pre className="text-preview">
                    {result.browser.capture.error || 'Roteiro concluído'}
                    {'\n'}
                    {result.browser.capture.logs?.join('\n')}
                  </pre>
                  {result.browser.capture.image && (
                    <img
                      className="web-evidence-image"
                      alt="Captura da verificação da entrega"
                      src={'data:image/png;base64,' + result.browser.capture.image}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </details>
      ))}
    </section>
  )
}

function loadReviewedMap(runId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem('ade:reviewed-changes:' + runId)
    return raw ? (JSON.parse(raw) as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function saveReviewedMap(runId: string, map: Record<string, string>) {
  try {
    localStorage.setItem('ade:reviewed-changes:' + runId, JSON.stringify(map))
  } catch {
    // ignore storage errors
  }
}

function FilesReview({ run, compareRuns }: { run: Run; compareRuns: Run[] }) {
  const [changes, load] = useState<ChangedFile[]>()
  const [changesError, setChangesError] = useState('')
  const [roundChanges, setRoundChanges] = useState<ChangedFile[]>()
  const [compareTo, setCompareTo] = useState('')
  const [onlyLastRound, setOnlyLastRound] = useState(false)
  const [viewMode, setViewMode] = useState<DiffViewMode>('unified')
  const [reviewedMap, setReviewedMap] = useState<Record<string, string>>(() => loadReviewedMap(run.id))
  const [path, select] = useState('')
  const [diff, show] = useState<Diff>()
  const syntax = useReviewSyntax(diff)
  const fontSize = useApp((s) => s.layout.fontSize)
  const rowHeight = Math.max(25, Math.ceil(fontSize * 1.65))
  const [diffError, warn] = useState('')
  const [chosen, choose] = useState<number[]>([])
  const [rev, refresh] = useState(0)
  const [loading, busy] = useState(false)
  const [delivery, showDelivery] = useState<DeliveryStatus>()
  const runList = useApp((s) => s.runs)
  const reviewVisible = useApp((s) => s.page === 'review')
  useEffect(() => {
    if (!run.deliveryManaged || !reviewVisible) return
    let current = true
    void call<DeliveryStatus>('deliveryStatus', { id: run.id })
      .then((value) => {
        if (current) showDelivery(value)
      })
      .catch((error) => {
        if (current) showDelivery({ error: describe(error), checks: [] })
      })
    return () => {
      current = false
    }
  }, [run.id, run.deliveryManaged, runList, rev, reviewVisible])
  const [preview, review] = useState<{ selection: Selection; initial: Preview; tab?: Tab }>()
  const [rangeAnchor, setRangeAnchor] = useState<LineTarget | null>(null)
  const [rangeSelection, setRangeSelection] = useState<LineRangeSelection | null>(null)
  const [dragSelection, setDragSelection] = useState<LineRangeSelection | null>(null)
  const lineDrag = useRef<
    { pointerId: number; anchor: LineTarget; end?: LineTarget; moved: boolean } | undefined
  >(undefined)
  const [commentDraft, setCommentDraft] = useState<ReviewCommentDraft>()
  const [savingComment, setSavingComment] = useState(false)
  const [independentReview, setIndependentReview] = useState(false)
  const [commentFilter, setCommentFilter] = useState<CommentFilter>('all')
  const [allComments, setAllComments] = useState<Comment[]>([])
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [busyAdjust, setBusyAdjust] = useState(false)
  const [submittingAdjust, setSubmittingAdjust] = useState(false)
  const submittingAdjustRef = useRef(false)
  const [adjustProposalPrompt, setAdjustProposalPrompt] = useState<{
    check: ProposalCheck
    ids: string[]
  }>()
  const [adjustPreview, setAdjustPreview] = useState<{
    proposalVersion: string
    conflictPolicy: ProposalConflictPolicy
    request: TaskRequest
    composed: Composed
    prompt: string
    excludedCount: number
    excludedBreakdown: ExcludedCommentsBreakdown
  }>()
  const [adjustError, setAdjustError] = useState<string>()
  const ws = useApp((s) => s.workspace!)
  const childRunsSig = useApp((s) =>
    s.runs
      .filter((r) => r.proposalFrom === run.id)
      .map((r) => `${r.id}:${r.status}`)
      .join(','),
  )
  useEffect(() => {
    setSelectedIds([])
    setCommentDraft(undefined)
    setIndependentReview(false)
    lineDrag.current = undefined
    setAdjustProposalPrompt(undefined)
    setAdjustPreview(undefined)
    setAdjustError(undefined)
    setCompareTo('')
    setOnlyLastRound(false)
    setReviewedMap(loadReviewedMap(run.id))
  }, [run.id])
  useEffect(() => {
    let live = true
    void call<Comment[]>('reviewComments', { id: run.id })
      .then((list) => {
        if (!live) return
        setAllComments(list)
        setSelectedIds((prev) => pruneSelectedCommentIds(prev, list))
      })
      .catch(() => {
        if (live) setAllComments([])
      })
    return () => {
      live = false
    }
  }, [run.id, rev, childRunsSig])
  useEffect(() => {
    if (!run.proposalFrom) {
      setRoundChanges(undefined)
      return
    }
    let live = true
    void call<ChangedFile[]>('changes', { id: run.id, compareTo: run.proposalFrom })
      .then((rows) => {
        if (live) setRoundChanges(rows)
      })
      .catch(() => {
        if (live) setRoundChanges(undefined)
      })
    return () => {
      live = false
    }
  }, [run.id, run.proposalFrom, rev])
  useEffect(() => {
    let live = true
    setChangesError('')
    void call<ChangedFile[]>('changes', {
      id: run.id,
      ...(compareTo ? { compareTo } : {}),
    })
      .then((rows) => {
        if (!live) return
        load(rows)
      })
      .catch((e) => {
        if (!live) return
        load([])
        setChangesError(describe(e))
      })
    return () => {
      live = false
    }
  }, [run.id, rev, compareTo])
  const roundPaths = useMemo(
    () => (roundChanges ? new Set(roundChanges.map((c) => c.path)) : undefined),
    [roundChanges],
  )
  const displayedChanges = useMemo(() => {
    if (!changes) return undefined
    if (onlyLastRound && roundPaths && !compareTo) {
      return changes.filter((c) => roundPaths.has(c.path))
    }
    return changes
  }, [changes, onlyLastRound, roundPaths, compareTo])
  useEffect(() => {
    if (!displayedChanges) return
    select((old) =>
      displayedChanges.some((row) => row.path === old) ? old : displayedChanges[0]?.path || '',
    )
  }, [displayedChanges])
  useEffect(() => {
    show(undefined)
    warn('')
    setRangeAnchor(null)
    setRangeSelection(null)
    setDragSelection(null)
    lineDrag.current = undefined
    if (!path) return
    let live = true
    void call<Diff>('diff', {
      id: run.id,
      path,
      ...(compareTo ? { compareTo } : {}),
    })
      .then((diff) => {
        if (live) {
          show(diff)
          choose(diff.hunks.map((h) => h.id))
        }
      })
      .catch((e) => {
        if (live) warn(describe(e))
      })
    return () => {
      live = false
    }
  }, [path, run.id, rev, compareTo])
  async function reloadAllComments() {
    try {
      const list = await call<Comment[]>('reviewComments', { id: run.id })
      setAllComments(list)
      setSelectedIds((prev) => pruneSelectedCommentIds(prev, list))
    } catch {
      // ignore background sync failure
    }
  }
  function syncComments(comments: Comment[]) {
    if (!diff) return
    show({ ...diff, comments })
    void reloadAllComments()
    const runTask = taskIdOf(run)
    if (get().taskContext?.taskId === runTask) {
      void loadTaskContext(runTask)
    }
  }
  function selectRange(anchor: LineTarget, target: LineTarget) {
    const selection = buildLineRange(anchor, target)
    if (selection && !commentDraft?.text.trim()) setRangeSelection(selection)
    return selection
  }
  const finishDrag = useEffectEvent((event: PointerEvent) => {
    const drag = lineDrag.current
    if (!drag?.end || drag.pointerId !== event.pointerId) return
    const end = drag.end
    drag.end = undefined
    setDragSelection(null)
    setRangeAnchor(drag.anchor)
    const selection = selectRange(drag.anchor, end)
    if (selection?.scope === 'range') comment(selection)
  })
  useEffect(() => {
    function cancelDrag() {
      lineDrag.current = undefined
      setDragSelection(null)
    }
    window.addEventListener('pointerup', finishDrag, true)
    window.addEventListener('pointercancel', cancelDrag, true)
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('pointerup', finishDrag, true)
      window.removeEventListener('pointercancel', cancelDrag, true)
      window.removeEventListener('blur', cancelDrag)
    }
  }, [])
  function lineSelection(target: LineTarget): ButtonHTMLAttributes<HTMLButtonElement> {
    if (readOnlyDiff) return { disabled: true }
    return {
      onPointerDown: (event) => {
        lineDrag.current =
          event.button === 0 && !event.shiftKey
            ? { pointerId: event.pointerId, anchor: target, moved: false }
            : undefined
      },
      onPointerEnter: (event) => {
        const drag = lineDrag.current
        if (
          !drag ||
          drag.pointerId !== event.pointerId ||
          !(event.buttons & 1) ||
          drag.anchor.side !== target.side ||
          (!drag.moved && drag.anchor.line === target.line)
        )
          return
        drag.moved = true
        drag.end = target
        if (!commentDraft?.text.trim()) setDragSelection(buildLineRange(drag.anchor, target))
      },
      onClick: (event) => {
        const dragged = lineDrag.current?.moved
        lineDrag.current = undefined
        if (dragged && event.detail) return
        if (event.shiftKey && rangeAnchor?.side === target.side) {
          const selection = selectRange(rangeAnchor, target)
          if (selection?.scope === 'range') comment(selection)
        } else {
          setRangeAnchor(target)
          selectRange(target, target)
        }
      },
      onKeyDown: (event) => {
        if (!event.shiftKey || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
        const area = event.currentTarget.closest('.diff-scroll')
        const lines = Array.from(
          area?.querySelectorAll<HTMLButtonElement>(`.diff-line-btn[data-side="${target.side}"]`) || [],
        )
        const next = lines[lines.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)]
        if (!next) return
        event.preventDefault()
        const anchor = rangeAnchor?.side === target.side ? rangeAnchor : target
        setRangeAnchor(anchor)
        const selection = selectRange(anchor, { ...target, line: Number(next.dataset.line) })
        if (selection?.scope === 'range') comment(selection, false)
        next.focus()
      },
    }
  }
  function comment(target: CommentRequestInput, focus = true) {
    if (!diff || savingComment) return
    if (commentDraft?.text.trim()) {
      message('Salve ou cancele o comentário em edição.')
      return
    }
    setCommentDraft({ target, text: '', visibility: 'batch', path, version: diff.version, focus })
  }
  function cancelComment() {
    if (savingComment) return
    setCommentDraft(undefined)
    setRangeAnchor(null)
    setRangeSelection(null)
  }
  const activeCommentDraft =
    diff && commentDraft?.path === path && commentDraft.version === diff.version && !compareTo
      ? commentDraft
      : undefined
  const rangeTarget = activeCommentDraft?.target
  const inlineDraft = useMemo(
    (): LineRangeSelection | undefined =>
      rangeTarget?.scope === 'range' && rangeTarget.side && rangeTarget.line && rangeTarget.endLine
        ? { scope: 'range', side: rangeTarget.side, line: rangeTarget.line, endLine: rangeTarget.endLine }
        : undefined,
    [rangeTarget],
  )
  async function saveComment() {
    if (!diff || !activeCommentDraft?.text.trim() || savingComment) return
    const { target: input, text, visibility } = activeCommentDraft
    setSavingComment(true)
    try {
      const snippet =
        input.scope !== 'file' && input.side && input.line
          ? extractDiffSnippet(diff, input.side, input.line, input.endLine)
          : null
      const comments = await call<Comment[]>('comment', {
        id: run.id,
        path,
        version: diff.version,
        currentVersion: diff.version,
        ...input,
        ...(visibility ? { visibility } : {}),
        ...(snippet ? { snippet } : {}),
        text: text.trim(),
      })
      setCommentDraft(undefined)
      setRangeAnchor(null)
      setRangeSelection(null)
      syncComments(comments)
    } catch (e) {
      fail(e)
    } finally {
      setSavingComment(false)
    }
  }
  async function changeVisibility(item: Comment, visibility: 'batch' | 'private' | 'manual') {
    const comments = await call<Comment[]>('commentVisibility', {
      id: run.id,
      commentId: item.id,
      visibility,
      currentVersion: diff?.version,
    })
    if (visibility === 'private') setSelectedIds((ids) => ids.filter((id) => id !== item.id))
    show((current) => (current && current.path === item.path ? { ...current, comments } : current))
    await reloadAllComments()
  }
  async function editComment(item: Comment) {
    if (!diff) return
    const text = await requestText(
      'Editar comentário',
      path + ' · ' + formatCommentAnchor(item) + ' · ' + short(item.version),
      item.text,
      true,
    )
    if (!text?.trim() || text.trim() === item.text) return
    const comments = await call<Comment[]>('commentEdit', {
      id: run.id,
      commentId: item.id,
      currentVersion: diff.version,
      text: text.trim(),
    })
    syncComments(comments)
  }
  async function replyComment(item: Comment) {
    if (!diff) return
    const text = await requestText(
      'Responder comentário',
      path + ' · ' + formatCommentAnchor(item),
      '',
      true,
    )
    if (!text?.trim()) return
    const comments = await call<Comment[]>('commentReply', {
      id: run.id,
      commentId: item.id,
      currentVersion: diff.version,
      text: text.trim(),
    })
    syncComments(comments)
  }
  async function toggleResolution(item: Comment) {
    if (!diff) return
    const next = item.resolution === 'resolved' ? 'open' : 'resolved'
    const comments = await call<Comment[]>('commentStatus', {
      id: run.id,
      commentId: item.id,
      currentVersion: diff.version,
      resolution: next,
    })
    syncComments(comments)
  }
  async function inspect() {
    if (!diff) return
    const tab = get().tabs.find((t) => t.id === keyOf({ root: run.root, path }))
    const selection: Selection = {
      id: run.id,
      path,
      version: diff.version,
      hunks: chosen,
      ...(tab?.dirty ? { buffer: tab.content, bufferHash: tab.hash } : {}),
    }
    busy(true)
    try {
      const initial = await call<Preview>('review', selection)
      review({ selection, initial, tab })
    } catch (e) {
      fail(e)
    } finally {
      busy(false)
    }
  }
  async function prepareAdjustPreview(
    proposalVersion: string,
    conflictPolicy: ProposalConflictPolicy,
    customPrompt?: string,
    requestedIds = selectedIds,
  ) {
    if (!requestedIds.length) return
    setBusyAdjust(true)
    setAdjustError(undefined)
    try {
      const freshComments = await call<Comment[]>('reviewComments', { id: run.id })
      setAllComments(freshComments)
      const validIds = pruneSelectedCommentIds(requestedIds, freshComments)
      setSelectedIds(validIds)
      if (!validIds.length) {
        fail('Nenhum dos comentários selecionados está elegível para envio.')
        return
      }
      let detailsRequest: Partial<TaskRequest> | undefined
      try {
        const details = await call<Details>('details', { id: run.id })
        detailsRequest = details.input?.request
      } catch {
        detailsRequest = undefined
      }
      const prompt = customPrompt?.trim() || adjustPreview?.prompt || DEFAULT_REVIEW_ADJUST_PROMPT
      const request = buildReviewAdjustRequest({
        run,
        detailsRequest,
        config: get().config,
        commentIds: validIds,
        proposalVersion,
        conflictPolicy,
        prompt,
      })
      const composed = await call<Composed>('compose', request)
      const chosenSet = new Set(validIds)
      const breakdown: ExcludedCommentsBreakdown = {
        unselected: 0,
        privateNotes: 0,
        resolved: 0,
        sent: 0,
        outdated: 0,
      }
      let excludedCount = 0
      for (const c of freshComments) {
        if (chosenSet.has(c.id)) continue
        excludedCount++
        if (c.visibility === 'private') breakdown.privateNotes++
        else if (isCommentOutdated(c, c.currentVersion || undefined)) breakdown.outdated++
        else if (c.resolution === 'resolved') breakdown.resolved++
        else if (c.delivery === 'sent') breakdown.sent++
        else breakdown.unselected++
      }
      setAdjustPreview({
        proposalVersion,
        conflictPolicy,
        request,
        composed,
        prompt,
        excludedCount,
        excludedBreakdown: breakdown,
      })
    } catch (e) {
      fail(e)
    } finally {
      setBusyAdjust(false)
    }
  }
  function pendingAdjustments(comments: Comment[]) {
    const manual = pruneSelectedCommentIds(selectedIds, comments)
    const pending = [...new Set([...selectBatchPendingIds(comments), ...manual])]
    return pending.length > 100 && manual.length ? manual : pending
  }
  async function requestAiAdjustments() {
    if (busyAdjust) return
    setBusyAdjust(true)
    try {
      const ids = pendingAdjustments(await call<Comment[]>('reviewComments', { id: run.id }))
      if (!ids.length) throw new Error('Nenhum comentário habilitado para envio em lote.')
      if (ids.length > 100)
        throw new Error('Marque até 100 comentários em “Incluir no ajuste” para este envio.')
      const check = await checkProposal(run, { root: run.root, mode: 'isolated' })
      if (check.requiresDecision) {
        setAdjustProposalPrompt({ check, ids })
        return
      }
      await prepareAdjustPreview(check.version, 'fail', undefined, ids)
    } catch (e) {
      fail(e)
    } finally {
      setBusyAdjust(false)
    }
  }
  async function confirmProposalForAdjust(policy: ProposalConflictPolicy, version: string) {
    const ids = adjustProposalPrompt?.ids
    setAdjustProposalPrompt(undefined)
    await prepareAdjustPreview(version, policy, undefined, ids)
  }
  async function confirmAdjustSend() {
    if (!adjustPreview || submittingAdjustRef.current) return
    submittingAdjustRef.current = true
    setSubmittingAdjust(true)
    setAdjustError(undefined)
    try {
      const sentIds = adjustPreview.request.reviewComments || []
      await startReviewAdjustments(adjustPreview.request)
      setAdjustPreview(undefined)
      setSelectedIds((prev) => prev.filter((id) => !sentIds.includes(id)))
      await reloadAllComments()
    } catch (e) {
      setAdjustError(describe(e))
    } finally {
      submittingAdjustRef.current = false
      setSubmittingAdjust(false)
    }
  }
  function toggleCommentSelection(id: string, checked: boolean) {
    setSelectedIds((prev) =>
      checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id),
    )
  }
  const pendingCount = pendingAdjustments(allComments).length
  const selectedByPath = useMemo(
    () => countSelectedByPath(allComments, selectedIds),
    [allComments, selectedIds],
  )
  const totalByPath = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const c of allComments) {
      if (c.path) counts[c.path] = (counts[c.path] || 0) + 1
    }
    return counts
  }, [allComments])
  const inFlightMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of allComments) {
      if (c.inFlightRunId) map.set(c.id, c.inFlightRunId)
    }
    return map
  }, [allComments])
  const openCommentsByPath = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const c of allComments) {
      if (c.path && c.resolution === 'open') counts[c.path] = (counts[c.path] || 0) + 1
    }
    return counts
  }, [allComments])
  const reviewedByPath = useMemo(() => {
    return Object.fromEntries(
      (displayedChanges || []).map((file) => [
        file.path,
        !compareTo && isFileReviewed(reviewedMap, file.path, JSON.stringify([file.before, file.after])),
      ]),
    )
  }, [displayedChanges, reviewedMap, compareTo])
  const reviewedCount = (displayedChanges || []).filter((file) => reviewedByPath[file.path]).length
  const fileIndex = displayedChanges?.findIndex((file) => file.path === path) ?? -1
  const orderedFiles = displayedChanges
    ? [...displayedChanges.slice(fileIndex + 1), ...displayedChanges.slice(0, fileIndex + 1)]
    : []
  const nextPending = orderedFiles.find((file) => file.path !== path && !reviewedByPath[file.path])
  function toggleFileReviewed() {
    const file = displayedChanges?.find((item) => item.path === path)
    if (!diff || compareTo || !file) return
    const next = { ...reviewedMap }
    if (reviewedByPath[path]) delete next[path]
    else next[path] = JSON.stringify([file.before, file.after])
    setReviewedMap(next)
    saveReviewedMap(run.id, next)
  }
  const compareOptions = useMemo(() => {
    const ordered = [...compareRuns].sort((a, b) => {
      if (a.id === run.proposalFrom) return -1
      if (b.id === run.proposalFrom) return 1
      return b.created - a.created
    })
    return ordered.map((r) => ({
      id: r.id,
      name:
        (r.id === run.proposalFrom ? 'Tentativa anterior · ' : '') +
        `#${r.attempt} (${short(r.id)}) · ${r.prompt.slice(0, 32)}`,
    }))
  }, [compareRuns, run.proposalFrom])
  const stats = useMemo(() => (diff ? diffStats(diff.hunks) : { added: 0, removed: 0 }), [diff])
  const currentFileReviewed = Boolean(!compareTo && diff && reviewedByPath[path])
  if (!changes || !displayedChanges) return <Spinner />
  const readOnlyDiff = Boolean(compareTo)
  const canFinalize = pendingCount > 0 && !readOnlyDiff
  const applyAction = diff && !readOnlyDiff && (
    <Button
      className={canFinalize ? '' : 'primary'}
      icon={Check}
      disabled={
        loading ||
        (run.deliveryManaged && (!delivery || !!delivery.error || chosen.length !== diff.hunks.length)) ||
        (!chosen.length && !!diff.hunks.length) ||
        (run.runtime === 'integrate' && run.status !== 'completed')
      }
      onClick={() => void inspect()}
    >
      Revisar aplicação {chosen.length ? '(' + chosen.length + ')' : ''}
    </Button>
  )
  return (
    <div className="page-columns">
      <div className="change-list scroll">
        <div className="side-head">
          <b>Arquivos · {displayedChanges.length}</b>
          <div className="grow" />
          <IconButton icon={RefreshCw} title="Atualizar revisão" onClick={() => refresh(rev + 1)} />
        </div>
        <small>
          {basename(ws.roots[run.root])} · {short(run.base) || 'Snapshot'}
          {displayedChanges.length > 0 && !compareTo
            ? ` · ${reviewedCount}/${displayedChanges.length} revisado(s)`
            : ''}
        </small>
        {!compareTo && nextPending && (
          <Button
            className="small"
            title="Próximo arquivo pendente"
            onClick={() => select(nextPending.path)}
          >
            Próximo pendente
          </Button>
        )}
        {roundPaths && !compareTo && (
          <Button
            className={'small' + (onlyLastRound ? ' selected' : '')}
            aria-pressed={onlyLastRound}
            onClick={() => setOnlyLastRound((v) => !v)}
          >
            Última rodada ({roundPaths.size})
          </Button>
        )}
        {displayedChanges.map((c) => {
          const fileTotal = totalByPath[c.path] || 0
          const fileSelected = selectedByPath[c.path] || 0
          const fileOpen = openCommentsByPath[c.path] || 0
          const fileReviewed = reviewedByPath[c.path]
          const stateClass = fileReviewed ? 'reviewed' : fileOpen > 0 ? 'commented' : 'pending'
          const stateLabel = fileReviewed
            ? 'Revisado'
            : fileOpen > 0
              ? `${fileOpen} comentário(s) aberto(s)`
              : 'Pendente'
          return (
            <button
              key={c.path}
              title={`${c.path} · ${stateLabel}`}
              className={path === c.path ? 'selected' : ''}
              onClick={() => select(c.path)}
            >
              <span className={'file-review-state ' + stateClass} aria-label={stateLabel}>
                {fileReviewed ? (
                  <Check size={12} aria-hidden="true" />
                ) : fileOpen > 0 ? (
                  <CircleDot size={12} aria-hidden="true" />
                ) : (
                  <Circle size={12} aria-hidden="true" />
                )}
              </span>
              <FileIcon path={c.path} />
              <span>{c.path}</span>
              {fileTotal > 0 && (
                <small className="file-comment-count" title="Selecionados / comentários">
                  {fileSelected > 0 ? `${fileSelected}/${fileTotal}` : fileTotal}
                </small>
              )}
              <b className={c.kind}>{c.kind[0].toUpperCase()}</b>
            </button>
          )
        })}
      </div>
      <div
        className="diff-view"
        style={
          {
            '--review-code-size': fontSize + 'px',
            '--review-row-height': rowHeight + 'px',
          } as React.CSSProperties
        }
      >
        {commentDraft?.text.trim() && !activeCommentDraft && (
          <div className="review-adjust-bar row wrap">
            <small>
              Comentário em edição em {commentDraft.path} · v.{short(commentDraft.version)}
            </small>
            <div className="grow" />
            <Button disabled={savingComment} onClick={cancelComment}>
              Descartar rascunho
            </Button>
          </div>
        )}
        {compareOptions.length > 0 && (
          <div className="review-compare-bar row wrap">
            <Select
              label="Comparar com"
              empty="Base original"
              options={compareOptions}
              value={compareTo}
              onChange={(next) => {
                setCompareTo(next)
                if (next) setOnlyLastRound(false)
              }}
            />
            {compareTo && (
              <>
                <small className="muted">
                  {short(run.id)} ↔ {short(compareTo)} · Comparação entre tentativas (somente leitura).
                </small>
                <div className="grow" />
                <Button className="small" onClick={() => setCompareTo('')}>
                  Voltar à base original
                </Button>
              </>
            )}
          </div>
        )}
        {changesError ? (
          <Empty icon={Trash2} title="Proposta indisponível">
            {changesError}
          </Empty>
        ) : !displayedChanges.length ? (
          <Empty icon={Check} title="Sem alterações de arquivo">
            {onlyLastRound
              ? 'Nenhum arquivo mudou em relação à tentativa anterior.'
              : 'Você ainda pode executar verificações nesta cópia.'}
          </Empty>
        ) : diffError ? (
          <Empty icon={TriangleAlert} title="Comparação indisponível">
            {diffError}
          </Empty>
        ) : !diff ? (
          <Spinner />
        ) : (
          <>
            <div className="diff-tools row wrap">
              <b title={path}>{path}</b>
              <span className="diff-stats">
                <span className="plus-stat">+{stats.added}</span>
                <span className="minus-stat">−{stats.removed}</span>
              </span>
              {diff.after == null && <span className="comment-badge outdated">Excluído</span>}
              <div className="grow" />
              {!readOnlyDiff && (
                <Button
                  className={'small' + (currentFileReviewed ? ' selected' : '')}
                  icon={Check}
                  aria-pressed={currentFileReviewed}
                  onClick={toggleFileReviewed}
                >
                  {currentFileReviewed ? 'Revisado' : 'Marcar como revisado'}
                </Button>
              )}
              {canFinalize ? (
                <Button
                  className="primary"
                  icon={Send}
                  disabled={busyAdjust}
                  onClick={() => void requestAiAdjustments()}
                >
                  {busyAdjust ? 'Preparando prévia…' : 'Finalizar revisão (' + pendingCount + ')'}
                </Button>
              ) : (
                applyAction
              )}
              <ReviewOptions key={path + compareTo} scope="do arquivo">
                <Button
                  icon={List}
                  aria-pressed={viewMode === 'unified'}
                  onClick={() => setViewMode('unified')}
                >
                  Unificada
                </Button>
                <Button
                  icon={Columns2}
                  aria-pressed={viewMode === 'split'}
                  onClick={() => setViewMode('split')}
                >
                  Lado a lado
                </Button>
                <Button icon={PenLine} onClick={() => void openFile({ path, root: run.root })}>
                  Abrir arquivo original
                </Button>
                <Button icon={FileDiff} onClick={() => setIndependentReview(true)}>
                  Revisar diff com IA
                </Button>
                {!readOnlyDiff && (
                  <Button icon={MessageSquare} onClick={() => comment({ scope: 'file' })}>
                    Comentar arquivo
                  </Button>
                )}
                {!readOnlyDiff && diff.hunks.length > 1 && (
                  <>
                    <Button
                      disabled={chosen.length === diff.hunks.length}
                      onClick={() => choose(diff.hunks.map((h) => h.id))}
                    >
                      Aceitar todos os trechos
                    </Button>
                    <Button disabled={!chosen.length} onClick={() => choose([])}>
                      Rejeitar todos os trechos
                    </Button>
                  </>
                )}
                {canFinalize && applyAction}
              </ReviewOptions>
            </div>
            {rangeSelection && !readOnlyDiff && !inlineDraft && (
              <div className="range-bar row wrap">
                <span>
                  Selecionado: <b>{formatCommentAnchor(rangeSelection)}</b>
                </span>
                <small className="muted">Arraste pelos números ou use Shift+clique no mesmo lado.</small>
                <div className="grow" />
                <Button
                  className="small primary"
                  icon={MessageSquare}
                  onClick={() => comment(rangeSelection)}
                >
                  {rangeSelection.scope === 'range'
                    ? `Comentar L${rangeSelection.line}–L${rangeSelection.endLine}`
                    : 'Comentar seleção'}
                </Button>
                <Button
                  className="small"
                  onClick={() => {
                    setRangeAnchor(null)
                    setRangeSelection(null)
                    if (!commentDraft?.text.trim()) setCommentDraft(undefined)
                  }}
                >
                  Limpar
                </Button>
              </div>
            )}
            {viewMode === 'split' ? (
              <SplitDiffRows
                run={run}
                diff={diff}
                chosen={chosen}
                choose={choose}
                readOnly={readOnlyDiff}
                selection={readOnlyDiff ? null : (dragSelection ?? inlineDraft ?? rangeSelection)}
                lineSelection={lineSelection}
                syntax={syntax}
                rowHeight={rowHeight}
                draft={inlineDraft}
                draftEditor={
                  inlineDraft &&
                  activeCommentDraft && (
                    <InlineReviewEditor
                      draft={activeCommentDraft}
                      saving={savingComment}
                      onChange={setCommentDraft}
                      onSave={() => void saveComment()}
                      onCancel={cancelComment}
                    />
                  )
                }
                comment={comment}
                selectedIds={selectedIds}
                inFlightMap={inFlightMap}
                onToggleCommentSelect={toggleCommentSelection}
                onReplyComment={(c) => void replyComment(c).catch(fail)}
                onEditComment={(c) => void editComment(c).catch(fail)}
                onToggleResolution={(c) => void toggleResolution(c).catch(fail)}
              />
            ) : (
              <DiffRows
                run={run}
                diff={diff}
                chosen={chosen}
                choose={choose}
                readOnly={readOnlyDiff}
                selection={readOnlyDiff ? null : (dragSelection ?? inlineDraft ?? rangeSelection)}
                lineSelection={lineSelection}
                syntax={syntax}
                rowHeight={rowHeight}
                draft={inlineDraft}
                draftEditor={
                  inlineDraft &&
                  activeCommentDraft && (
                    <InlineReviewEditor
                      draft={activeCommentDraft}
                      saving={savingComment}
                      onChange={setCommentDraft}
                      onSave={() => void saveComment()}
                      onCancel={cancelComment}
                    />
                  )
                }
                comment={comment}
                selectedIds={selectedIds}
                inFlightMap={inFlightMap}
                onToggleCommentSelect={toggleCommentSelection}
                onReplyComment={(c) => void replyComment(c).catch(fail)}
                onEditComment={(c) => void editComment(c).catch(fail)}
                onToggleResolution={(c) => void toggleResolution(c).catch(fail)}
              />
            )}
            {!!diff.comments.length &&
              !readOnlyDiff &&
              (() => {
                const hydratedComments = diff.comments.map((c) => ({
                  ...c,
                  inFlightRunId: c.inFlightRunId || inFlightMap.get(c.id) || null,
                }))
                const summary = summarizeComments(hydratedComments, diff.version)
                const pendingCount = hydratedComments.filter((c) => c.delivery !== 'sent').length
                const filtered = hydratedComments.filter((c) => {
                  if (commentFilter === 'open') return c.resolution === 'open'
                  if (commentFilter === 'resolved') return c.resolution === 'resolved'
                  if (commentFilter === 'pending') return c.delivery !== 'sent'
                  if (commentFilter === 'sent') return c.delivery === 'sent'
                  return true
                })
                return (
                  <div className="comments-panel">
                    <div className="comments-head row wrap">
                      <b>
                        Comentários ({summary.total}) · {pendingCount} pendentes · {summary.sent} enviados ·{' '}
                        {summary.open} abertos · {summary.resolved} resolvidos
                        {summary.outdated > 0 ? ` · ${summary.outdated} de versão anterior` : ''}
                      </b>
                      <div className="grow" />
                      {selectedIds.length > 0 && (
                        <Button className="small" onClick={() => setSelectedIds([])}>
                          Limpar seleção
                        </Button>
                      )}
                      <div className="comment-filters row" role="group" aria-label="Filtrar comentários">
                        {(
                          [
                            ['all', 'Todos'],
                            ['pending', 'Pendentes'],
                            ['sent', 'Enviados'],
                            ['open', 'Abertos'],
                            ['resolved', 'Resolvidos'],
                          ] as const
                        ).map(([key, label]) => (
                          <Button
                            key={key}
                            className={'small' + (commentFilter === key ? ' primary' : '')}
                            aria-pressed={commentFilter === key}
                            onClick={() => setCommentFilter(key)}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <div className="comments scroll">
                      {filtered.map((c) => (
                        <CommentCard
                          key={c.id}
                          comment={c}
                          diffVersion={diff.version}
                          selected={selectedIds.includes(c.id)}
                          run={run}
                          onToggleSelect={toggleCommentSelection}
                          onReply={(item) => void replyComment(item).catch(fail)}
                          onEdit={(item) => void editComment(item).catch(fail)}
                          onToggleResolution={(item) => void toggleResolution(item).catch(fail)}
                          onChangeVisibility={(item, visibility) =>
                            void changeVisibility(item, visibility).catch(fail)
                          }
                        />
                      ))}
                      {!filtered.length && <small className="muted">Nenhum comentário neste filtro.</small>}
                    </div>
                  </div>
                )
              })()}
          </>
        )}
        {run.deliveryManaged && <DeliveryVerification status={delivery} run={run} />}
        <Verification run={run} />
      </div>
      {activeCommentDraft && !inlineDraft && diff && (
        <Dialog
          title="Comentar alteração"
          wide
          onClose={() => {
            if (!savingComment) setCommentDraft(undefined)
          }}
          actions={
            <>
              <Button disabled={savingComment} onClick={() => setCommentDraft(undefined)}>
                Cancelar
              </Button>
              <Button
                className="primary"
                busy={savingComment}
                disabled={!activeCommentDraft.text.trim()}
                onClick={() => void saveComment()}
              >
                Confirmar
              </Button>
            </>
          }
        >
          <div className="stack review-diff-request">
            <Field
              label={
                path +
                ' · ' +
                formatCommentAnchor({
                  ...activeCommentDraft.target,
                  line: activeCommentDraft.target.line ?? null,
                  endLine: activeCommentDraft.target.endLine ?? null,
                  side: activeCommentDraft.target.side ?? null,
                })
              }
            >
              <textarea
                data-dialog-focus
                rows={5}
                value={activeCommentDraft.text}
                onChange={(event) => setCommentDraft({ ...activeCommentDraft, text: event.target.value })}
              />
            </Field>
            <Field label="Destino do comentário">
              <Select
                label="Destino do comentário"
                value={activeCommentDraft.visibility}
                empty="Seleção manual"
                options={commentDestinations}
                onChange={(visibility) =>
                  setCommentDraft({
                    ...activeCommentDraft,
                    visibility: visibility === 'batch' || visibility === 'private' ? visibility : '',
                  })
                }
              />
            </Field>
          </div>
        </Dialog>
      )}
      {independentReview && (
        <ReviewDiffDialog
          key={run.id + compareTo}
          id={run.id}
          compareTo={compareTo}
          files={displayedChanges || []}
          currentPath={path}
          onClose={() => setIndependentReview(false)}
        />
      )}
      {adjustProposalPrompt && (
        <ProposalDecisionDialog
          check={adjustProposalPrompt.check}
          busy={busyAdjust}
          onCancel={() => setAdjustProposalPrompt(undefined)}
          onConfirm={(policy, version) => void confirmProposalForAdjust(policy, version).catch(fail)}
        />
      )}
      {adjustPreview && (
        <ReviewAdjustDialog
          run={run}
          proposalVersion={adjustPreview.proposalVersion}
          conflictPolicy={adjustPreview.conflictPolicy}
          initialPrompt={adjustPreview.prompt}
          composed={adjustPreview.composed}
          excludedCount={adjustPreview.excludedCount}
          excludedBreakdown={adjustPreview.excludedBreakdown}
          busy={submittingAdjust || busyAdjust}
          error={adjustError}
          onChangePrompt={async (nextPrompt) =>
            prepareAdjustPreview(adjustPreview.proposalVersion, adjustPreview.conflictPolicy, nextPrompt)
          }
          onCancel={() => {
            if (submittingAdjust || busyAdjust) return
            setAdjustPreview(undefined)
            setAdjustError(undefined)
          }}
          onRemoveComment={(id) => {
            const ids = (adjustPreview.request.reviewComments || []).filter((value) => value !== id)
            if (ids.length) {
              void prepareAdjustPreview(
                adjustPreview.proposalVersion,
                adjustPreview.conflictPolicy,
                adjustPreview.prompt,
                ids,
              )
            } else {
              setSelectedIds([])
              setAdjustPreview(undefined)
            }
          }}
          onConfirm={confirmAdjustSend}
        />
      )}
      {preview && (
        <Apply
          {...preview}
          run={run}
          close={() => review(undefined)}
          complete={() => {
            review(undefined)
            set({ refresh: get().refresh + 1 })
            void refreshGit().catch(fail)
          }}
        />
      )}
    </div>
  )
}
export function Combine({
  runs,
  close,
  initial = [],
}: {
  runs: Run[]
  close: () => void
  initial?: string[]
}) {
  const [chosen, choose] = useState(() =>
    initial.filter((id) => runs.some((run) => run.id === id && !run.deliveryManaged)),
  )
  const [command, change] = useState('')
  const [busy, working] = useState(false)
  const [result, show] = useState<{ runs: Run[]; check?: CheckResult }>()
  async function combine() {
    working(true)
    try {
      const data = await call<{ runs: Run[]; check?: CheckResult }>('combine', {
        workspace: get().workspace!.id,
        ids: chosen,
        command,
      })
      show(data)
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <Dialog
      title="Revisão integrada"
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Fechar</Button>
          <Button disabled={chosen.length < 2 || busy} className="primary" onClick={() => void combine()}>
            {busy ? 'Integrando…' : 'Combinar cópias'}
          </Button>
        </>
      }
    >
      <p>Selecione as tentativas para mesclar em novas cópias. O checkout atual será preservado.</p>
      <div className="integration-list">
        {runs
          .filter((r) => !r.deliveryManaged)
          .map((r) => (
            <label className="check" key={r.id}>
              <input
                type="checkbox"
                checked={chosen.includes(r.id)}
                onChange={(e) =>
                  choose(e.target.checked ? [...chosen, r.id] : chosen.filter((i) => i !== r.id))
                }
              />
              {short(r.id)} · {r.prompt}
            </label>
          ))}
      </div>
      <Field
        label="Verificação local opcional"
        hint="Para várias raízes, execute na pasta que contém root-0, root-1 etc."
      >
        <input placeholder="node --test" value={command} onChange={(e) => change(e.target.value)} />
      </Field>
      {result && (
        <>
          {result.check && (
            <pre className="text-preview">
              Saída {result.check.code}
              {'\n'}
              {result.check.stdout}
              {result.check.stderr}
            </pre>
          )}
          {result.runs.map((r) =>
            r.status === 'completed' ? (
              <Button
                key={r.id}
                icon={ChevronRight}
                onClick={() => {
                  updateRun(r)
                  selectRun(r.id)
                  navigate('review')
                  close()
                }}
              >
                Revisar raiz {r.root + 1} · {short(r.id)}
              </Button>
            ) : (
              <div key={r.id} className="error-block">
                Raiz {r.root + 1} · {r.error || 'Integração interrompida'}
              </div>
            ),
          )}
        </>
      )}
    </Dialog>
  )
}
export default function ReviewPage() {
  const all = useApp((s) => s.runs)
  const selected = useApp((s) => s.layout.selection)
  const activeTask = useApp((s) => s.layout.activeTask)
  const navBack = useApp((s) => s.navBack)
  const focused = useApp((s) => s.maximized === 'editor')
  const [discardedIds, setDiscardedIds] = useState<string[]>([])
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [busyDiscard, setBusyDiscard] = useState(false)
  const allReviewable = all.filter((r) => isReviewableRun(r) && !discardedIds.includes(r.id))
  const { run, taskRuns } = resolveReviewRun(allReviewable, selected, activeTask)
  const runs = taskRuns.length
    ? [...taskRuns, ...allReviewable.filter((r) => !taskRuns.some((t) => t.id === r.id))]
    : allReviewable
  const compareRuns = run
    ? allReviewable.filter((r) => r.id !== run.id && r.workspace === run.workspace && r.root === run.root)
    : []
  const [combine, open] = useState(false)
  const [proposalPrompt, setProposalPrompt] = useState<ProposalCheck>()
  const [busyProposal, setBusyProposal] = useState(false)
  const pickRun = (id: string) => {
    const picked = allReviewable.find((r) => r.id === id)
    layout({ selection: id, ...(picked ? { activeTask: taskIdOf(picked) } : {}) })
  }
  async function discardProposal() {
    if (!run || busyDiscard) return
    setBusyDiscard(true)
    try {
      await call('discard', { id: run.id, confirm: true })
      const nextDiscarded = [...discardedIds, run.id]
      setDiscardedIds(nextDiscarded)
      setConfirmDiscard(false)
      const fallback = allReviewable.find((r) => r.id !== run.id)
      layout({ selection: fallback?.id || '' })
      set({ refresh: get().refresh + 1 })
      message('Proposta descartada. O histórico da conversa foi preservado.')
    } finally {
      setBusyDiscard(false)
    }
  }
  async function startFromProposal() {
    if (!run || busyProposal) return
    setBusyProposal(true)
    try {
      const check = await checkProposal(run, { root: run.root, mode: 'isolated' })
      if (check.requiresDecision) {
        setProposalPrompt(check)
        return
      }
      await continueFromProposal(run, { version: check.version, conflictPolicy: 'fail' })
      navigate('runs')
    } finally {
      setBusyProposal(false)
    }
  }
  async function confirmProposalDecision(
    policy: ProposalConflictPolicy,
    version: string,
    withoutCopy = false,
  ) {
    if (!run || busyProposal) return
    setBusyProposal(true)
    try {
      await continueFromProposal(run, { version, conflictPolicy: policy, withoutCopy })
      setProposalPrompt(undefined)
      navigate('runs')
    } finally {
      setBusyProposal(false)
    }
  }
  const backTargetTask = activeTask || taskIdOf(run)
  const canGoBackToTask = navBack.length > 0 && navBack.at(-1)?.taskId === backTargetTask
  const returnToTask = () => (canGoBackToTask ? goBack() : openTaskRuns(backTargetTask, run?.id))
  const canReturn = navBack.length > 0 || !!backTargetTask
  return (
    <section className="page review-page">
      <PageTitle
        title="Revisão"
        icon={FileDiff}
        actions={
          <>
            {canReturn && (
              <Button icon={ArrowLeft} onClick={returnToTask}>
                Voltar à tarefa
              </Button>
            )}
            {run && (
              <Select
                label="Execução para revisar"
                options={runs.map((r) => ({
                  id: r.id,
                  name: short(r.id) + ' · ' + r.prompt.slice(0, 50),
                }))}
                value={run.id}
                onChange={pickRun}
              />
            )}
            {(run || allReviewable.length >= 2) && (
              <ReviewOptions key={run?.id} scope="da proposta">
                {run && (
                  <>
                    <Button
                      icon={focused ? Minimize2 : Maximize2}
                      onClick={() => toggleMaximized('editor')}
                    >
                      {focused ? 'Restaurar painéis' : 'Focar no diff'}
                    </Button>
                    <Button
                      icon={Layers3}
                      disabled={busyProposal}
                      onClick={() => void startFromProposal().catch(fail)}
                    >
                      Continuar da proposta
                    </Button>
                  </>
                )}
                <Button
                  icon={GitMerge}
                  disabled={allReviewable.filter((r) => !r.deliveryManaged).length < 2}
                  onClick={() => open(true)}
                >
                  Integrar propostas
                </Button>
                {run && (
                  <Button
                    className="danger"
                    icon={Trash2}
                    disabled={busyDiscard}
                    onClick={() => setConfirmDiscard(true)}
                  >
                    Descartar proposta
                  </Button>
                )}
              </ReviewOptions>
            )}
          </>
        }
      />
      {run ? (
        <>
          <div className="review-caption row wrap">
            <span>
              {run.agent} · {timestamp(run.created)} · {run.environment}
            </span>
            {run.proposalFrom && (
              <Button className="small flat" icon={Layers3} onClick={() => pickRun(run.proposalFrom!)}>
                Proposta anterior #{short(run.proposalFrom)}
              </Button>
            )}
          </div>
          <FilesReview key={run.id} run={run} compareRuns={compareRuns} />
        </>
      ) : activeTask && allReviewable.length > 0 ? (
        <Empty
          icon={FileDiff}
          title="Nenhuma cópia isolada nesta tarefa"
          action={
            <div className="row wrap">
              <Button icon={ArrowLeft} onClick={() => openTaskRuns(activeTask)}>
                Voltar à tarefa
              </Button>
              <Select
                label="Abrir outra execução"
                empty="Escolher outra tarefa para revisar"
                options={allReviewable.map((r) => ({
                  id: r.id,
                  name: short(r.id) + ' · ' + r.prompt.slice(0, 50),
                }))}
                value=""
                onChange={pickRun}
              />
            </div>
          }
        >
          A tarefa atual não possui alterações em cópia isolada. Volte à tarefa ou escolha explicitamente
          outra execução.
        </Empty>
      ) : (
        <Empty
          icon={FileDiff}
          title="Nenhuma cópia para revisar"
          action={<Button onClick={() => navigate('runs')}>Ver execuções</Button>}
        >
          Execute uma tarefa com acesso em cópia isolada para comparar as mudanças.
        </Empty>
      )}
      {combine && <Combine runs={allReviewable} close={() => open(false)} />}
      {confirmDiscard && run && (
        <Dialog
          title="Descartar proposta"
          onClose={() => !busyDiscard && setConfirmDiscard(false)}
          actions={
            <>
              <Button disabled={busyDiscard} onClick={() => setConfirmDiscard(false)}>
                Cancelar
              </Button>
              <Button
                className="danger"
                icon={Trash2}
                busy={busyDiscard}
                onClick={() => void discardProposal().catch(fail)}
              >
                Confirmar descarte
              </Button>
            </>
          }
        >
          <p>
            A cópia isolada da tentativa <b>#{short(run.id)}</b> será removida. Os arquivos originais do
            projeto permanecerão intactos e o histórico da conversa continuará disponível.
          </p>
        </Dialog>
      )}
      {proposalPrompt && run && (
        <ProposalDecisionDialog
          check={proposalPrompt}
          busy={busyProposal}
          onCancel={() => setProposalPrompt(undefined)}
          onConfirm={(policy, version) => void confirmProposalDecision(policy, version, false).catch(fail)}
          onFallbackWithoutCopy={() => void confirmProposalDecision('fail', '', true).catch(fail)}
        />
      )}
    </section>
  )
}
