import { composingText } from '../lib/shortcuts'
import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type PointerEvent as Pointer,
} from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  Circle,
  Clock3,
  FileBadge,
  Braces,
  FileCode2,
  FileJson,
  FileText,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Minus,
  PauseCircle,
  Plus,
  RotateCcw,
  ShieldCheck,
  X,
  type LucideIcon,
} from 'lucide-react'
import { actionLabels, diagnoseError, type RecoveryActionKind } from '../lib/errors'
import { basename, fail, get, navigate, set, settings, toggleMaximized, trust, useApp } from '../lib/store'
import type { Named, Run, Status, WorkbenchPanel } from '../lib/types'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; size?: number }
export function Button({
  icon: Icon,
  children,
  size = 15,
  className = '',
  busy,
  disabled,
  ...props
}: ButtonProps & { busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={'button ' + className}
      aria-busy={busy || props['aria-busy']}
      disabled={busy || disabled}
    >
      {busy ? (
        <LoaderCircle aria-hidden="true" size={size} className="spin" />
      ) : (
        Icon && <Icon aria-hidden="true" size={size} />
      )}
      {children}
    </button>
  )
}
export function IconButton({
  icon: Icon,
  size = 16,
  className = '',
  title,
  ...props
}: ButtonProps & { icon: LucideIcon; title: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      {...props}
      className={'icon-button ' + className}
    >
      <Icon size={size} aria-hidden="true" />
    </button>
  )
}
export function Field({
  label,
  hint,
  children,
  className = '',
}: {
  label: string
  hint?: string
  children: ReactNode
  className?: string
}) {
  return (
    <label className={'field ' + className}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}
export function Select({
  value,
  options,
  onChange,
  empty,
  label,
  title = label,
  disabled,
  className = '',
}: {
  value: string
  options: Named[]
  onChange: (id: string) => void
  empty?: string
  label: string
  title?: string
  disabled?: boolean
  className?: string
}) {
  return (
    <span className={'select ' + className}>
      <select
        title={title || undefined}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <ChevronDown size={13} aria-hidden="true" />
    </span>
  )
}
export function Empty({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <Icon size={29} strokeWidth={1.45} />
      <strong>{title}</strong>
      {children && <div>{children}</div>}
      {action}
    </div>
  )
}
export function Spinner() {
  return (
    <div className="spinner" role="status">
      <LoaderCircle size={20} className="spin" aria-hidden="true" />
      <span className="sr-only">Carregando…</span>
    </div>
  )
}
export function Dialog({
  title,
  children,
  onClose,
  actions,
  wide = false,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  actions?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const dialog = ref.current!
    const opener = document.activeElement
    dialog.showModal()
    dialog
      .querySelector<HTMLElement>('[data-dialog-focus], [data-initial-focus]')
      ?.focus({ preventScroll: true })
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])
  const keepFocus = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented || composingText(event.nativeEvent)) return
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, summary, [tabindex], [contenteditable="true"]',
      ),
    ).filter(
      (item) =>
        item.tabIndex >= 0 &&
        !item.matches(':disabled') &&
        !item.closest('[inert]') &&
        item.getClientRects().length > 0 &&
        getComputedStyle(item).visibility === 'visible',
    )
    const first = items[0]
    const last = items.at(-1)
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next?.focus()
    }
  }
  return (
    <dialog
      ref={ref}
      className={'dialog ' + (wide ? 'wide' : '')}
      onKeyDown={keepFocus}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-label={title}
      aria-labelledby={titleId}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <IconButton icon={X} title="Fechar" onClick={onClose} />
      </header>
      <div className="dialog-body scroll">{children}</div>
      {actions && <footer>{actions}</footer>}
    </dialog>
  )
}
export function InputPrompt() {
  const m = useApp((s) => s.modal)
  const [value, setValue] = useState(m?.initial || '')
  if (!m) return null
  const finish = (v: string | null) => {
    set({ modal: undefined })
    m.resolve(v)
  }
  return (
    <Dialog
      title={m.title}
      wide={m.multiline}
      onClose={() => finish(null)}
      actions={
        <>
          <Button onClick={() => finish(null)}>Cancelar</Button>
          <Button className="primary" onClick={() => finish(value)}>
            Confirmar
          </Button>
        </>
      }
    >
      <Field label={m.label}>
        {m.multiline ? (
          <textarea data-dialog-focus value={value} rows={15} onChange={(e) => setValue(e.target.value)} />
        ) : (
          <input
            data-dialog-focus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              // O WebKit pode encerrar a composição antes do Enter e ainda informar 229.
              if (e.key === 'Enter' && !composingText(e.nativeEvent)) finish(value)
            }}
          />
        )}
      </Field>
    </Dialog>
  )
}
export function DraftConfirmDialog() {
  const prompt = useApp((s) => s.draftPrompt)
  if (!prompt) return null
  return (
    <Dialog
      title={prompt.title}
      onClose={prompt.cancel}
      actions={
        <>
          <Button data-dialog-focus onClick={prompt.cancel}>
            Manter rascunho
          </Button>
          <Button className="danger" onClick={prompt.confirm}>
            {prompt.actionLabel}
          </Button>
        </>
      }
    >
      <p>{prompt.body}</p>
      {!!prompt.summary.length && (
        <ul className="draft-summary">
          {prompt.summary.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
      {prompt.hasExcerpt && (
        <small>
          O trecho selecionado do editor não é gravado em disco por privacidade e permanecerá disponível
          apenas nesta sessão até o próximo envio ou fechamento.
        </small>
      )}
    </Dialog>
  )
}
export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  const latest = toasts.at(-1)
  return (
    <div className="toasts">
      <span className="sr-only" role="status">
        {latest && !latest.error ? latest.text : ''}
      </span>
      <span className="sr-only" role="alert">
        {latest?.error ? latest.text : ''}
      </span>
      {toasts.map((t) => (
        <div className={'toast ' + (t.error ? 'error' : '')} key={t.id}>
          {t.error ? <AlertCircle size={17} aria-hidden="true" /> : <Check size={17} aria-hidden="true" />}
          <span>{t.text}</span>
          <IconButton
            title="Dispensar"
            icon={X}
            size={14}
            onClick={() => set({ toasts: get().toasts.filter((a) => a.id !== t.id) })}
          />
        </div>
      ))}
    </div>
  )
}
export function TrustNotice() {
  const ws = useApp((s) => s.workspace)
  if (ws?.trusted) return null
  return (
    <div className="notice">
      <ShieldCheck size={16} />
      <div>
        <b>Execução restrita</b>
        <p>Autorize este projeto para usar processos e agentes.</p>
        <Button onClick={() => void trust().catch(fail)}>Revisar confiança</Button>
      </div>
    </div>
  )
}
export function PageTitle({
  icon: Icon,
  title,
  subtitle,
  actions,
}: {
  icon: LucideIcon
  title: string
  subtitle?: string
  actions?: ReactNode
}) {
  return (
    <header className="page-title">
      <div className="row">
        <Icon size={20} aria-hidden="true" />
        <h1>{title}</h1>
        {subtitle && <span className="muted">{subtitle}</span>}
      </div>
      <div className="row">{actions}</div>
    </header>
  )
}
export function FileIcon({ path, size = 15 }: { path: string; size?: number }) {
  const ext = basename(path).split('.').at(-1)!.toLowerCase()
  let Icon = FileCode2,
    color = 'var(--muted)'
  if (['ts', 'tsx', 'mjs', 'js', 'jsx'].includes(ext))
    return (
      <span
        className={'file-letter ' + (ext.includes('t') ? 'ts' : 'js')}
        style={{ width: size, height: size }}
      >
        {ext.includes('t') ? 'TS' : 'JS'}
      </span>
    )
  if (['json', 'toml', 'yaml', 'yml'].includes(ext)) {
    Icon = FileJson
    color = '#dfb972'
  }
  if (['md', 'log', 'txt'].includes(ext)) {
    Icon = FileText
    color = '#8faad3'
  }
  if (['css', 'scss', 'less'].includes(ext)) {
    Icon = Braces
    color = '#b0a2e5'
  }
  if (['py', 'go'].includes(ext)) color = '#7dd0e6'
  if (['rs', 'html', 'vue', 'svg'].includes(ext)) color = '#ed9e75'
  if (path.includes('SKILL.md')) {
    Icon = FileBadge
    color = 'var(--mint)'
  }
  return <Icon size={size} style={{ color }} />
}
export function PanelMaximize({ panel, name }: { panel: WorkbenchPanel; name: string }) {
  const active = useApp((s) => s.maximized === panel)
  return (
    <IconButton
      icon={active ? Minimize2 : Maximize2}
      size={14}
      title={`${active ? 'Restaurar' : 'Maximizar'} ${name}`}
      aria-pressed={active}
      onClick={() => toggleMaximized(panel)}
    />
  )
}

export function Resizer({
  vertical = false,
  value,
  onChange,
  min = 165,
  max = 560,
  reverse = false,
  label,
}: {
  vertical?: boolean
  value: number
  onChange: (n: number) => void
  min?: number
  max?: number
  reverse?: boolean
  label: string
}) {
  const start = useRef({ value: 0, axis: 0 })
  function down(e: Pointer<HTMLDivElement>) {
    e.currentTarget.focus({ preventScroll: true })
    start.current = { value, axis: vertical ? e.clientY : e.clientX }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e: Pointer<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const delta = ((vertical ? e.clientY : e.clientX) - start.current.axis) * (reverse ? -1 : 1)
    onChange(Math.min(max, Math.max(min, start.current.value + delta)))
  }
  return (
    <div
      aria-label={label}
      role="separator"
      aria-orientation={vertical ? 'horizontal' : 'vertical'}
      aria-valuemin={min}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      onKeyDown={(e) => {
        const more = vertical ? 'ArrowDown' : 'ArrowRight'
        const less = vertical ? 'ArrowUp' : 'ArrowLeft'
        if (![more, less, 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const delta = (e.key === more ? 1 : -1) * (reverse ? -1 : 1) * (e.shiftKey ? 32 : 8)
        onChange(
          e.key === 'Home' ? min : e.key === 'End' ? max : Math.min(max, Math.max(min, value + delta)),
        )
      }}
      className={'resizer ' + (vertical ? 'horizontal' : '')}
      onPointerDown={down}
      onPointerMove={move}
    />
  )
}
export const statusText: Record<Status, string> = {
  completed: 'Concluída',
  running: 'Executando',
  queued: 'Na fila',
  failed: 'Falhou',
  waiting: 'Aguardando decisão',
  delegating: 'Delegando',
  blocked: 'Bloqueada',
  cancelled: 'Cancelada',
  interrupted: 'Interrompida',
  cancelling: 'Cancelando',
}
const statusIcons: Record<string, LucideIcon> = {
  queued: Clock3,
  pending: Clock3,
  waiting: PauseCircle,
  approval: PauseCircle,
  running: LoaderCircle,
  delegating: LoaderCircle,
  cancelling: LoaderCircle,
  completed: Check,
  passed: Check,
  reused: RotateCcw,
  cancelled: Minus,
  skipped: Minus,
}
export function StatusIndicator({ state }: { state: string }) {
  const Icon = statusIcons[state] || AlertCircle
  return <Icon size={13} className={Icon === LoaderCircle ? 'spin' : undefined} aria-hidden="true" />
}
export function StatusBadge({ run, compact = false }: { run: Run; compact?: boolean }) {
  return (
    <span
      className={'status ' + run.status}
      title={statusText[run.status]}
      role={compact ? 'img' : undefined}
      aria-label={compact ? statusText[run.status] : undefined}
    >
      <StatusIndicator state={run.status} />
      {!compact && statusText[run.status]}
    </span>
  )
}
export function CheckList({
  values,
  options,
  onChange,
}: {
  values: string[]
  options: Named[]
  onChange: (v: string[]) => void
}) {
  return (
    <div className="check-list">
      {options.map((o) => (
        <label key={o.id} className="check">
          <input
            type="checkbox"
            checked={values.includes(o.id)}
            onChange={(e) =>
              onChange(e.target.checked ? [...values, o.id] : values.filter((x) => x !== o.id))
            }
          />
          {o.name}
        </label>
      ))}
    </div>
  )
}
export function Chip({
  children,
  onRemove,
  removeLabel,
  add = false,
  title,
}: {
  children: ReactNode
  onRemove?: () => void
  removeLabel?: string
  add?: boolean
  title?: string
}) {
  return (
    <span className="chip" title={title}>
      {add ? <Plus size={12} /> : <Circle size={6} fill="currentColor" />}
      {children}
      {onRemove && (
        <IconButton
          icon={X}
          size={12}
          title="Remover"
          aria-label={removeLabel || 'Remover'}
          onClick={onRemove}
        />
      )}
    </span>
  )
}
export function Copyable({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      className="flat"
      onClick={() =>
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          })
          .catch(fail)
      }
    >
      {done ? 'Copiado' : 'Copiar'}
    </Button>
  )
}

export function ErrorRecoveryCard({
  error,
  runtime,
  agent,
  status,
  className = '',
  hasAppliedEffects = false,
  primaryActions = true,
  preservedNote,
  autoFocus = false,
  onRetry,
  onSwitchAgent,
  onInspectContext,
  onOpenReview,
  onDismiss,
}: {
  error: string
  runtime?: string
  agent?: string
  status?: string
  className?: string
  hasAppliedEffects?: boolean
  primaryActions?: boolean
  preservedNote?: string
  autoFocus?: boolean
  onRetry?: () => void
  onSwitchAgent?: () => void
  onInspectContext?: () => void
  onOpenReview?: () => void
  onDismiss?: () => void
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [showInstructions, setShowInstructions] = useState(false)
  const diagnosis = diagnoseError(error, { runtime, agent, status, hasAppliedEffects })
  const trusted = useApp((s) => s.workspace?.trusted ?? true)
  useEffect(() => {
    setShowInstructions(false)
    if (!autoFocus) return
    const frame = window.requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }))
    return () => window.cancelAnimationFrame(frame)
  }, [error, autoFocus])
  const visibleActions = diagnosis.actions.filter((kind) => {
    if (kind === 'retry') return Boolean(onRetry)
    if (kind === 'switchAgent') return Boolean(onSwitchAgent)
    if (kind === 'inspectContext') return Boolean(onInspectContext)
    if (kind === 'openReview') return Boolean(onOpenReview)
    if (kind === 'instructions') return Boolean(diagnosis.instructions)
    return true
  })
  function trigger(kind: RecoveryActionKind) {
    if (kind === 'retry') onRetry?.()
    else if (kind === 'switchAgent') onSwitchAgent?.()
    else if (kind === 'inspectContext') onInspectContext?.()
    else if (kind === 'openReview') onOpenReview?.()
    else if (kind === 'openProviders') settings('providers')
    else if (kind === 'openLimits') navigate('agents')
    else if (kind === 'openPermissions') {
      if (!trusted) void trust().catch(fail)
      else settings('general')
    } else if (kind === 'instructions') setShowInstructions((v) => !v)
  }
  return (
    <div
      ref={cardRef}
      className={'error-block error-recovery' + (className ? ' ' + className : '')}
      role="alert"
      tabIndex={-1}
      data-error-category={diagnosis.category}
    >
      <div className="row wrap">
        <AlertCircle size={16} aria-hidden="true" />
        <b className="grow">{diagnosis.title}</b>
        {onDismiss && <IconButton icon={X} size={14} title="Dispensar erro" onClick={onDismiss} />}
      </div>
      <p>{diagnosis.cause}</p>
      {preservedNote && <small className="error-preserved">{preservedNote}</small>}
      {diagnosis.avoidRepeatWarning && <p className="error-warning">{diagnosis.avoidRepeatWarning}</p>}
      {showInstructions && diagnosis.instructions && (
        <p className="error-instructions">{diagnosis.instructions}</p>
      )}
      {visibleActions.length > 0 && (
        <div className="row wrap error-recovery-actions">
          {visibleActions.map((kind, index) => {
            const isPrimary = primaryActions && index === 0 && !(kind === 'retry' && hasAppliedEffects)
            return (
              <Button
                key={kind}
                className={'small' + (isPrimary ? ' primary' : '')}
                aria-expanded={kind === 'instructions' ? showInstructions : undefined}
                onClick={() => trigger(kind)}
              >
                {actionLabels[kind]}
              </Button>
            )
          })}
        </div>
      )}
      {diagnosis.technical && (
        <details className="error-technical">
          <summary>Detalhes técnicos</summary>
          <pre>{diagnosis.technical}</pre>
        </details>
      )}
    </div>
  )
}
