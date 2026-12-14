import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles/base.css'
import './styles/chrome.css'
import './styles/workbench.css'
import './styles/pages.css'
import App from './App'

createRoot(document.getElementById('root')!).render(<App />)
