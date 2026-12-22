import { useLayoutEffect, useMemo, useRef } from 'react'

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
