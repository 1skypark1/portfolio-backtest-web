import { AppShell } from './components/AppShell'

// The app root owns nothing but the shell: each tab has its own gate (the lab's data and engine, the market file, the
// account session), so none waits for another.
export default function App() {
  return <AppShell />
}
