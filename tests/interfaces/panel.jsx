import { useState } from 'react'
import { createRoot } from 'react-dom/client'

let change
function Panel() {
  const [lines, set] = useState(['', '', '', '', ''])
  change = set
  return (
    <main>
      <section aria-label="Código">
        <h1>Órbita</h1>
        <div id="editor"></div>
        <output id="status">{lines[4]}</output>
        <div id="terminal" aria-label="Terminal"></div>
      </section>
      <aside aria-label="Conversas">
        {lines.slice(0, 4).map((answer, index) => (
          <article key={index}>
            <h2>Conversa {index + 1}</h2>
            <pre>{answer}</pre>
          </article>
        ))}
      </aside>
    </main>
  )
}

export function mount() {
  createRoot(document.body).render(<Panel />)
}

export function update(index, text) {
  change((lines) => lines.map((line, i) => (i === index ? text : line)))
}
