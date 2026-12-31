// Temporary folders for the node tests. Every folder made here is removed when the test file's process exits, which it
// does after a pass and after a failed test. A process that is killed leaves them.
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const made = []

// Some tests take write access away from a folder of their fixture, which also stops its removal.
function openFolders(dir) {
  if (!lstatSync(dir).isDirectory()) return
  chmodSync(dir, 0o700)
  for (const name of readdirSync(dir)) openFolders(join(dir, name))
}

function remove(dir) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    openFolders(dir)
    rmSync(dir, { recursive: true, force: true })
  }
}

process.on('exit', () => {
  for (const dir of made) {
    // One folder that will not go must not keep the others, or turn a passed file into a failed one.
    try { remove(dir) } catch (error) { process.stderr.write(`test-temp: ${dir} is left: ${error.message}\n`) }
  }
})

/** For a folder that the code under test made and leaves behind. */
export function removeAtExit(dir) {
  made.push(dir)
}

export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}
