// Tests for the leak check of .githooks/pre-push (.githooks/push-leak-check.sh, #79, ADR 0003). Everything runs in temp
// git repos with a local bare origin and a real `git push`, so the hook is exercised the way git runs it. gitleaks is a
// stub on PATH unless a test says it needs the real one; the word list is a temp file named by PBL_PUSH_BLOCKLIST.
// The blocked word in these tests is a made-up one: the real list lives outside the repository.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const hooksDir = fileURLToPath(new URL('../.githooks', import.meta.url))
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const checkScript = join(hooksDir, 'push-leak-check.sh')

const WORD = 'zorblax' // stands for a value on the owner's list
const gitleaksPath = spawnSync('sh', ['-c', 'command -v gitleaks'], { encoding: 'utf8' }).stdout.trim()

/**
 * A work clone with a bare origin, the pre-push hook enabled and a stub gitleaks on PATH. `develop` holds one commit that
 * is already on origin. The blocklist file does not exist until a test writes it.
 */
function repo({ realGitleaks = false, withStub = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'push-guard-'))
  const bin = join(root, 'bin')
  const log = join(root, 'calls.log')
  mkdirSync(bin)
  // The tools the hook needs besides gitleaks: link them so PATH can be a directory of our own.
  for (const tool of ['git', 'bash', 'sh', 'grep', 'awk', 'sed', 'cat', 'mktemp', 'rm', 'cut', 'tr', 'head', 'sort', 'wc', 'dirname', 'basename']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim()
    if (found) symlinkSync(found, join(bin, tool))
  }
  if (realGitleaks) symlinkSync(gitleaksPath, join(bin, 'gitleaks'))
  else if (withStub) {
    writeFileSync(join(bin, 'gitleaks'), `#!/bin/sh\necho "gitleaks $*" >> "${log}"\nexit "\${STUB_GITLEAKS_EXIT:-0}"\n`)
    chmodSync(join(bin, 'gitleaks'), 0o755)
  }
  const blocklist = join(root, 'push-blocklist.txt')
  const env = {
    ...process.env,
    PATH: bin,
    HOME: root,
    PBL_PUSH_BLOCKLIST: blocklist,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
  }
  delete env.PBL_MERGE_LOCK_PUSH
  const run = (cwd, cmd, args, extra = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...env, ...extra } })
  const git = (cwd, ...args) => {
    const r = run(cwd, 'git', args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  git(root, 'init', '-q', '--bare', '-b', 'develop', origin)
  git(root, 'clone', '-q', origin, work)
  git(work, 'checkout', '-q', '-b', 'develop')
  writeFileSync(join(work, 'a'), '1\n')
  git(work, 'add', 'a')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'push', '-q', 'origin', 'develop') // before the hook is on
  git(work, 'config', 'core.hooksPath', hooksDir)
  const commit = (file, content, message = file) => {
    mkdirSync(join(work, file, '..'), { recursive: true })
    writeFileSync(join(work, file), content)
    git(work, 'add', file)
    git(work, 'commit', '-q', '-m', message)
  }
  const push = (...args) => run(work, 'git', ['push', ...args])
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  const remoteRefs = () => git(origin, 'for-each-ref', '--format=%(refname)')
  return { root, bin, work, origin, blocklist, run, git, commit, push, calls, remoteRefs }
}

test('shell syntax is valid and shellcheck is clean', () => {
  for (const f of [checkScript, join(hooksDir, 'pre-push')]) assert.equal(spawnSync('bash', ['-n', f]).status, 0, f)
  const sc = spawnSync('shellcheck', ['-x', checkScript, join(hooksDir, 'pre-push')], { encoding: 'utf8', cwd: repoRoot })
  assert.equal(sc.status, 0, sc.stdout || sc.stderr)
})

test('a tracked file is never matched by .gitignore, and the new rules ignore what must not be published', () => {
  // No global or system ignore file: the verdict must come from the repository's own rules.
  const isolated = { ...process.env, HOME: tmpdir(), XDG_CONFIG_HOME: join(tmpdir(), 'no-xdg'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const tracked = spawnSync('git', ['ls-files', '--cached', '--ignored', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8', env: isolated })
  assert.equal(tracked.status, 0, tracked.stderr)
  assert.equal(tracked.stdout.trim(), '', 'tracked files match a .gitignore rule')
  const must = [
    'server.pem', 'a/b/id.key', 'cert.crt', 'cert.cer', 'store.p12', 'store.pfx', 'run.log', 'a/b/debug.log', 'rows.csv', 'a/rows.csv',
    'x.zip', 'x.tar', 'x.tar.gz', 'x.tgz', 'x.gz', 'x.7z', 'x.rar', 'x.bz2', 'x.xz', 'dump.sql', 'dump.dump', 'private/notes.md',
    'a/private/notes.md',
  ]
  for (const p of must) {
    const r = spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: repoRoot, env: isolated })
    assert.equal(r.status, 0, `${p} is not ignored`)
  }
})

test('a push with new content from the word list is refused on a new branch, naming the place and not the word', () => {
  const r = repo()
  writeFileSync(r.blocklist, `# a comment\n\n${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/x')
  r.commit('docs/note.md', `fine\nthis has ${WORD} inside\n`, 'add a note')
  const out = r.push('origin', 'claude/x')
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /docs\/note\.md/)
  assert.match(out.stderr, /line 2/)
  assert.ok(!out.stderr.includes(WORD), 'the refusal must not print the value')
  assert.ok(!r.remoteRefs().includes('claude/x'))
})

test('the word list is checked on an existing branch too, and only the new commits count', () => {
  const r = repo()
  // The word is already on origin (pushed before the list existed): a later push must not be refused for it.
  r.git(r.work, 'checkout', '-q', '-b', 'claude/x')
  r.commit('old.md', `${WORD}\n`)
  assert.equal(r.push('origin', 'claude/x').status, 0)
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.commit('clean.md', 'nothing here\n')
  assert.equal(r.push('origin', 'claude/x').status, 0, 'a clean commit on top of old content passes')
  r.commit('later.md', `more ${WORD}\n`)
  const out = r.push('origin', 'claude/x')
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /later\.md/)
  assert.ok(!out.stderr.includes(WORD))
  // A branch cut from the old content, with nothing new of its own, is a push of no new commits.
  r.git(r.work, 'checkout', '-q', 'claude/x~1')
  assert.equal(r.push('origin', 'HEAD:refs/heads/claude/y').status, 0)
})

test('the commit message, author and committer are read too', () => {
  const r = repo()
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/m')
  r.commit('ok.md', 'fine\n', `mentions ${WORD} here`)
  const msg = r.push('origin', 'claude/m')
  assert.notEqual(msg.status, 0)
  assert.match(msg.stderr, /message/)
  assert.ok(!msg.stderr.includes(WORD))

  r.git(r.work, 'checkout', '-q', '-B', 'claude/n', 'develop')
  writeFileSync(join(r.work, 'ok2.md'), 'fine\n')
  r.git(r.work, 'add', 'ok2.md')
  assert.equal(r.run(r.work, 'git', ['commit', '-q', '-m', 'plain'], { GIT_AUTHOR_NAME: `${WORD}-laptop` }).status, 0)
  const author = r.push('origin', 'claude/n')
  assert.notEqual(author.status, 0)
  assert.match(author.stderr, /author/)
  assert.ok(!author.stderr.includes(WORD))

  r.git(r.work, 'checkout', '-q', '-B', 'claude/o', 'develop')
  writeFileSync(join(r.work, 'ok3.md'), 'fine\n')
  r.git(r.work, 'add', 'ok3.md')
  assert.equal(r.run(r.work, 'git', ['commit', '-q', '-m', 'plain'], { GIT_COMMITTER_EMAIL: `me@${WORD}.example` }).status, 0)
  const committer = r.push('origin', 'claude/o')
  assert.notEqual(committer.status, 0)
  assert.match(committer.stderr, /committer/)
  assert.ok(!committer.stderr.includes(WORD))
})

test('a file name from the list is refused even when the content is clean', () => {
  const r = repo()
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/p')
  r.commit(`docs/${WORD}-notes.md`, 'fine\n')
  const out = r.push('origin', 'claude/p')
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /path/)
  assert.ok(!out.stderr.includes(WORD))
})

test('tags are checked: a lightweight tag on new commits, and the message of an annotated tag', () => {
  const r = repo()
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/t')
  r.commit('leak.md', `${WORD}\n`)
  r.git(r.work, 'tag', 'v-light')
  const light = r.push('origin', 'v-light')
  assert.notEqual(light.status, 0)
  assert.match(light.stderr, /leak\.md/)
  assert.ok(!r.remoteRefs().includes('v-light'))

  r.git(r.work, 'checkout', '-q', '-B', 'claude/u', 'develop')
  r.commit('clean.md', 'fine\n')
  r.git(r.work, 'tag', '-a', 'v-note', '-m', `release of ${WORD}`)
  const annotated = r.push('origin', 'v-note')
  assert.notEqual(annotated.status, 0)
  assert.match(annotated.stderr, /tag/)
  assert.ok(!annotated.stderr.includes(WORD))

  r.git(r.work, 'tag', '-a', 'v-ok', '-m', 'a normal release')
  assert.equal(r.push('origin', 'v-ok').status, 0)
  assert.match(r.remoteRefs(), /refs\/tags\/v-ok/)
})

test('a ref name from the list is refused', () => {
  const r = repo()
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', `claude/${WORD}`)
  r.commit('ok.md', 'fine\n')
  const out = r.push('origin', `claude/${WORD}`)
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /ref name/)
  assert.ok(!out.stderr.includes(WORD))
})

test('content a merge commit brings in from another branch is not counted, but what the merge itself adds is', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/side')
  r.commit('shared.txt', 'side\n')
  r.git(r.work, 'checkout', '-q', '-b', 'claude/main2', 'develop')
  r.commit('shared.txt', 'main\n', 'main change')
  r.git(r.work, 'checkout', '-q', 'develop')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/main2')
  assert.equal(r.run(r.work, 'git', ['push', 'origin', 'develop'], { PBL_MERGE_LOCK_PUSH: '1' }).status, 0, 'develop reaches origin before the list exists')
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/m')
  const merge = r.run(r.work, 'git', ['merge', '-q', 'claude/side'])
  assert.notEqual(merge.status, 0, 'the two sides conflict')
  writeFileSync(join(r.work, 'shared.txt'), `resolved with ${WORD}\n`)
  r.git(r.work, 'add', 'shared.txt')
  r.git(r.work, 'commit', '-q', '-m', 'merge')
  const out = r.push('origin', 'claude/m')
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /shared\.txt/)
  assert.ok(!out.stderr.includes(WORD))
})

test('removing a listed word is not a finding, and deleting a branch skips the check', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/d')
  r.commit('old.md', `${WORD}\n`)
  assert.equal(r.push('origin', 'claude/d').status, 0)
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.commit('old.md', 'cleaned\n', 'remove it')
  assert.equal(r.push('origin', 'claude/d').status, 0, 'a commit that removes the word is clean')
  assert.equal(r.push('origin', ':claude/d').status, 0)
  assert.ok(!r.remoteRefs().includes('claude/d'))
})

test('without a word list the push warns and gitleaks alone decides', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/w')
  r.commit('a.md', `${WORD}\n`)
  const out = r.push('origin', 'claude/w')
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stderr, /word list/i)
  assert.match(out.stderr, new RegExp(r.blocklist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(r.calls(), /gitleaks /)
})

test('a word list that cannot be read or has a broken pattern refuses the push', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/b')
  r.commit('a.md', 'fine\n')
  writeFileSync(r.blocklist, 'fine\n(unclosed\n')
  const broken = r.push('origin', 'claude/b')
  assert.notEqual(broken.status, 0)
  assert.match(broken.stderr, /word list/i)
  writeFileSync(r.blocklist, `${WORD}\n`)
  chmodSync(r.blocklist, 0o000)
  const unreadable = r.push('origin', 'claude/b')
  chmodSync(r.blocklist, 0o600)
  if (process.getuid?.() !== 0) {
    assert.notEqual(unreadable.status, 0)
    assert.match(unreadable.stderr, /cannot be read/)
  }
  assert.ok(!r.remoteRefs().includes('claude/b'))
  assert.equal(r.push('origin', 'claude/b').status, 0, 'a good list lets the clean push through')
})

test('gitleaks missing, failing or finding something refuses the push, with the leak named only by place', () => {
  const missing = repo({ withStub: false })
  missing.git(missing.work, 'checkout', '-q', '-b', 'claude/g')
  missing.commit('a.md', 'fine\n')
  const none = missing.push('origin', 'claude/g')
  assert.notEqual(none.status, 0)
  assert.match(none.stderr, /gitleaks is not installed/)
  assert.ok(!missing.remoteRefs().includes('claude/g'))

  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/g')
  r.commit('a.md', 'fine\n')
  const failed = r.run(r.work, 'git', ['push', 'origin', 'claude/g'], { STUB_GITLEAKS_EXIT: '3' })
  assert.notEqual(failed.status, 0)
  assert.match(failed.stderr, /gitleaks failed/)
  const found = r.run(r.work, 'git', ['push', 'origin', 'claude/g'], { STUB_GITLEAKS_EXIT: '99' })
  assert.notEqual(found.status, 0)
  assert.match(found.stderr, /gitleaks found/)
  assert.ok(!r.remoteRefs().includes('claude/g'))
  const ok = r.push('origin', 'claude/g')
  assert.equal(ok.status, 0, ok.stderr)
  const call = r.calls().trim().split('\n').find((l) => l.includes('--log-opts'))
  assert.match(call, /gitleaks git /)
  assert.match(call, /--log-opts \S+ --not /, 'gitleaks reads only the new commits')
  assert.match(r.calls(), /gitleaks stdin /, 'the commit messages go to gitleaks too')
})

test('a push to develop keeps its old rule and goes through the check too', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/a')
  r.commit('docs/x.md', 'fine\n')
  r.git(r.work, 'checkout', '-q', 'develop')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  const direct = r.push('origin', 'develop')
  assert.notEqual(direct.status, 0)
  assert.match(direct.stderr, /ops\/merge-lock\.sh push/)
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/b')
  r.commit('docs/y.md', `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', 'develop')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/b')
  const viaLock = r.run(r.work, 'git', ['push', 'origin', 'develop'], { PBL_MERGE_LOCK_PUSH: '1' })
  assert.notEqual(viaLock.status, 0, 'the lock helper does not exempt a push from the word list')
  assert.match(viaLock.stderr, /docs\/y\.md/)
})

test('a push with nothing new to send passes: git gives the hook no lines', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/up')
  r.commit('a.md', 'fine\n')
  assert.equal(r.push('origin', 'claude/up').status, 0)
  writeFileSync(r.blocklist, `${WORD}\n`)
  const again = r.push('origin', 'claude/up')
  assert.equal(again.status, 0, again.stderr)
  r.git(r.work, 'tag', 'v-up')
  assert.equal(r.push('origin', '--tags').status, 0)
  const tagsAgain = r.push('origin', '--tags')
  assert.equal(tagsAgain.status, 0, tagsAgain.stderr)
})

test('a stale remote-tracking ref does not hide commits the remote does not have', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/old')
  r.commit('old.md', `${WORD}\n`)
  assert.equal(r.push('origin', 'claude/old').status, 0)
  // The branch goes from the remote behind this clone's back: origin/claude/old stays here, pointing at the old commit.
  r.git(r.origin, 'update-ref', '-d', 'refs/heads/claude/old')
  assert.match(r.git(r.work, 'branch', '-r'), /origin\/claude\/old/)
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/new')
  r.commit('new.md', 'fine\n')
  const out = r.push('origin', 'claude/new')
  assert.notEqual(out.status, 0, 'the old commit is not on the remote, so it is new to it')
  assert.match(out.stderr, /old\.md/)
  assert.ok(!out.stderr.includes(WORD))
})

test('an empty file is found by its path, a deleted file is not, and a path with spaces is named whole', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/e')
  r.commit('old.md', 'content\n')
  assert.equal(r.push('origin', 'claude/e').status, 0)
  writeFileSync(r.blocklist, `${WORD}\n`)
  // Deleting a file whose name is on the list is a clean-up, not a leak.
  r.git(r.work, 'mv', 'old.md', 'tmp-name.md')
  r.git(r.work, 'commit', '-q', '-m', 'rename away')
  assert.equal(r.push('origin', 'claude/e').status, 0)

  writeFileSync(join(r.work, `${WORD}.md`), '')
  r.git(r.work, 'add', `${WORD}.md`)
  r.git(r.work, 'commit', '-q', '-m', 'empty file')
  const empty = r.push('origin', 'claude/e')
  assert.notEqual(empty.status, 0)
  assert.match(empty.stderr, /path of changed file/)
  assert.ok(!empty.stderr.includes(WORD))

  r.git(r.work, 'reset', '-q', '--hard', 'HEAD~1')
  r.commit('dir with space/my file.md', `line one\n${WORD}\n`)
  const spaced = r.push('origin', 'claude/e')
  assert.notEqual(spaced.status, 0)
  assert.match(spaced.stderr, /dir with space\/my file\.md line 2/)
})

test('a word in a line that is not valid UTF-8, or split by NUL bytes, is still found', () => {
  const r = repo()
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/bin')
  mkdirSync(join(r.work, 'x'))
  writeFileSync(join(r.work, 'x/legacy.txt'), Buffer.concat([Buffer.from([0xb0, 0xa1, 0xff, 0x20]), Buffer.from(`${WORD}\n`)]))
  r.git(r.work, 'add', 'x/legacy.txt')
  r.git(r.work, 'commit', '-q', '-m', 'legacy encoding')
  const bytes = r.push('origin', 'claude/bin')
  assert.notEqual(bytes.status, 0)
  assert.match(bytes.stderr, /legacy\.txt line 1/)
  r.git(r.work, 'checkout', '-q', '-B', 'claude/wide', 'develop')
  writeFileSync(join(r.work, 'wide.txt'), Buffer.from(WORD.split('').join('\0') + '\0\n'))
  r.git(r.work, 'add', 'wide.txt')
  r.git(r.work, 'commit', '-q', '-m', 'utf-16 style')
  const wide = r.push('origin', 'claude/wide')
  assert.notEqual(wide.status, 0)
  assert.match(wide.stderr, /wide\.txt line 1/)
})

test('a commit message cannot imitate the scanner\'s markers to hide what follows', () => {
  const r = repo()
  writeFileSync(r.blocklist, `${WORD}\n`)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/spoof')
  r.commit('a.md', `${WORD}\n`, '\u0001D\n@@x@@D\n@@x@@M\n+++ b/other\n@@ -0,0 +1 @@\nplain')
  const out = r.push('origin', 'claude/spoof')
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /a\.md line 1/)
})

test('an anchored pattern on a path or a ref name does not make the refusal print it', () => {
  const r = repo()
  writeFileSync(r.blocklist, `^${WORD}\\.md$\n^refs/heads/claude/${WORD}$\n`)
  r.git(r.work, 'checkout', '-q', '-b', `claude/${WORD}`)
  r.commit(`${WORD}.md`, 'fine\n')
  r.commit('other.md', 'fine\n')
  const out = r.push('origin', `claude/${WORD}`)
  assert.notEqual(out.status, 0)
  assert.ok(!out.stderr.includes(WORD), out.stderr)
  assert.match(out.stderr, /ref #1: ref name/)
  assert.match(out.stderr, /path of changed file #1/)
})

test('a destination whose refs cannot be listed refuses the push', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/l')
  r.commit('a.md', 'fine\n')
  const out = r.push(join(r.root, 'no-such-origin.git'), 'claude/l')
  assert.notEqual(out.status, 0)
})

test('with the real gitleaks, a project rule match is refused by place and a clean push passes', { skip: gitleaksPath ? false : 'gitleaks is not installed' }, () => {
  const r = repo({ realGitleaks: true })
  copyFileSync(join(repoRoot, '.gitleaks.toml'), join(r.work, '.gitleaks.toml'))
  const secret = `tsck_live_${'Ab12'.repeat(5)}`
  r.git(r.work, 'checkout', '-q', '-b', 'claude/real')
  r.commit('clean.md', 'fine\n')
  const clean = r.push('origin', 'claude/real')
  assert.equal(clean.status, 0, clean.stderr)
  r.commit('keys.txt', `${secret}\n`)
  const leak = r.push('origin', 'claude/real')
  assert.notEqual(leak.status, 0)
  assert.match(leak.stderr, /keys\.txt:1/)
  assert.match(leak.stderr, /pbl-toss-live-key/)
  assert.ok(!leak.stderr.includes(secret) && !leak.stdout.includes(secret))
  assert.equal(r.git(r.origin, 'rev-parse', 'claude/real'), r.git(r.work, 'rev-parse', 'claude/real~1'))
  // gitleaks reads file changes; the hook feeds it the messages too.
  r.git(r.work, 'reset', '-q', '--hard', 'HEAD~1')
  r.commit('fine.md', 'fine\n', `pasted ${secret} by mistake`)
  const inMessage = r.push('origin', 'claude/real')
  assert.notEqual(inMessage.status, 0)
  assert.match(inMessage.stderr, /pbl-toss-live-key in a commit message/)
  assert.ok(!inMessage.stderr.includes(secret))
})

test('a push with nothing leaky and no list still goes through, as every other worker pushes today', () => {
  const r = repo()
  r.git(r.work, 'checkout', '-q', '-b', 'claude/ok')
  r.commit('src/a.ts', 'export const a = 1\n')
  r.commit('docs/b.md', '문서\n')
  const out = r.push('-u', 'origin', 'claude/ok')
  assert.equal(out.status, 0, out.stderr)
  assert.equal(r.git(r.origin, 'rev-parse', 'claude/ok'), r.git(r.work, 'rev-parse', 'HEAD'))
})

test('the repository carries an MIT license and the README says so', () => {
  const license = readFileSync(join(repoRoot, 'LICENSE'), 'utf8')
  assert.match(license, /^MIT License\n/)
  assert.match(license, /Permission is hereby granted, free of charge/)
  assert.match(license, /Copyright \(c\) 2026 \S+/)
  assert.match(readFileSync(join(repoRoot, 'README.md'), 'utf8'), /^## 라이선스\n\n.*\[MIT\]\(LICENSE\)/m)
})
