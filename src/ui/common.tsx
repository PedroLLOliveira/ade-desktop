import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type PointerEvent as Pointer,
} from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  Circle,
  FileBadge,
  Braces,
  FileCode2,
  FileJson,
  FileText,
  LoaderCircle,
  Minus,
  Plus,
  ShieldCheck,
  X,
  type LucideIcon,
} from 'lucide-react'
import { activeRun, basename, fail, get, set, trust, useApp } from '../lib/store'
import type { Named, Run, Status } from '../lib/types'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; size?: number }
export function Button({ icon: Icon, children, size = 15, className = '', ...props }: ButtonProps) {
  return (
    <button type="button" {...props} className={'button ' + className}>
      {Icon && <Icon size={size} />}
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
      <Icon size={size} />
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
  disabled,
  className = '',
}: {
  value: string
  options: Named[]
  onChange: (id: string) => void
  empty?: string
  label: string
  disabled?: boolean
  className?: string
}) {
  return (
    <span className={'select ' + className}>
      <select
        title={label}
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
      <ChevronDown size={13} />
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
    <div className="spinner">
      <LoaderCircle size={20} className="spin" />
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
  useEffect(() => {
    const d = ref.current!
    const previous = document.activeElement
    d.showModal() // O diálogo fechado impede que o campo receba foco.
    d.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => {
      d.close()
      // A limpeza do React pode ocorrer depois da remoção do diálogo do DOM.
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={'dialog ' + (wide ? 'wide' : '')}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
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
          <textarea data-initial-focus value={value} rows={15} onChange={(e) => setValue(e.target.value)} />
        ) : (
          <input
            data-initial-focus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              // O WebKit pode encerrar a composição antes do Enter e ainda informar 229.
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229)
                finish(value)
            }}
          />
        )}
      </Field>
    </Dialog>
  )
}
export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div role="status" className={'toast ' + (t.error ? 'error' : '')} key={t.id}>
          {t.error ? <AlertCircle size={17} /> : <Check size={17} />}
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
        <Icon size={20} />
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
export function StatusBadge({ run, compact = false }: { run: Run; compact?: boolean }) {
  const Icon = activeRun(run)
    ? LoaderCircle
    : run.status === 'completed'
      ? Check
      : run.status === 'cancelled'
        ? Minus
        : AlertCircle
  return (
    <span className={'status ' + run.status} title={statusText[run.status]}>
      <Icon size={13} className={activeRun(run) && run.status !== 'waiting' ? 'spin' : ''} />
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
  add = false,
}: {
  children: ReactNode
  onRemove?: () => void
  add?: boolean
}) {
  return (
    <span className="chip">
      {add ? <Plus size={12} /> : <Circle size={6} fill="currentColor" />}
      {children}
      {onRemove && <IconButton icon={X} size={12} title="Remover" onClick={onRemove} />}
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
