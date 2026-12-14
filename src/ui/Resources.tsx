import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { call } from '../lib/bridge'
import { fail } from '../lib/store'
import { IconButton } from './common'

type Usage = {
  appKiB: number | null
  totalKiB: number | null
  processes: { pid: number; kind: string; name: string; pssKiB: number | null }[]
  containers: { name: string; memory: string | null; cpu: string | null }[]
}
const mib = (n: number | null) => (n == null ? '—' : (n / 1024).toFixed(1) + ' MiB')
export function Resources() {
  const [info, change] = useState<Usage>()
  const read = () => void call<Usage>('resources').then(change).catch(fail)
  useEffect(() => read(), [])
  if (!info) return null
  return (
    <section className="settings-section">
      <div className="row">
        <h2>Uso de memória</h2>
        <div className="grow" />
        <IconButton icon={RefreshCw} title="Atualizar métricas" onClick={read} />
      </div>
      {info.appKiB === null ? (
        <small>A medição de PSS está disponível no Linux.</small>
      ) : (
        <>
          <div className="row">
            ADE e WebView <b>{mib(info.appKiB)}</b>
            <div className="grow" />
            Total observado <b>{mib(info.totalKiB)}</b>
          </div>
          <table>
            <thead>
              <tr>
                <th>PID</th>
                <th>Processo</th>
                <th>Categoria</th>
                <th>PSS</th>
              </tr>
            </thead>
            <tbody>
              {info.processes.map((row) => (
                <tr key={row.pid}>
                  <td>{row.pid}</td>
                  <td>{row.name}</td>
                  <td>{row.kind}</td>
                  <td>{mib(row.pssKiB)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <small>
            Processos descendentes no host. A memória de serviços externos, máquinas remotas e processos do
            daemon Docker não entra nesta soma.
          </small>
        </>
      )}
      {!!info.containers.length && (
        <table>
          <thead>
            <tr>
              <th>Container ADE</th>
              <th>Memória e limite</th>
              <th>CPU</th>
            </tr>
          </thead>
          <tbody>
            {info.containers.map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td>{c.memory || '—'}</td>
                <td>{c.cpu || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
