import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * date-code-diff-snapshot-prune.sh 를 진짜 폴더 위에서 돌린다. 바꾸는 것은 없다 —
 * 파일시스템이 외부 경계이고, 하드링크가 걸렸는지는 inode 로 본다.
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const repoDir = path.resolve(here, '..')
const SCRIPT = 'date-code-diff-snapshot-prune.sh'

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const bash = process.platform === 'win32' ? GIT_BASH : 'bash'
const hasBash = process.platform !== 'win32' || existsSync(GIT_BASH)

const posix = (p: string): string => p.replace(/\\/g, '/')

interface Fixture {
  app: string
  root: string
}

/** 스크립트는 app/ 에(상태 폴더가 그 옆에 생긴다), 스냅샷은 rel/ 에 */
function makeFixture(): Fixture {
  const base = mkdtempSync(path.join(tmpdir(), 'prune-'))
  const app = path.join(base, 'app')
  const root = path.join(base, 'rel')
  mkdirSync(app)
  mkdirSync(root)
  copyFileSync(path.join(repoDir, SCRIPT), path.join(app, SCRIPT))
  return { app, root }
}

/** files: 날짜 폴더 아래 상대 경로 → 내용 */
function snapshot(fx: Fixture, dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(fx.root, dir, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
}

function run(fx: Fixture, args: string[]) {
  return spawnSync(bash, [posix(path.join(fx.app, SCRIPT)), ...args], { encoding: 'utf8' })
}

const file = (fx: Fixture, ...parts: string[]): string => path.join(fx.root, ...parts)
const ino = (p: string): bigint => statSync(p, { bigint: true }).ino
const linked = (a: string, b: string): boolean => ino(a) === ino(b)

test('앞 날짜와 같은 파일만 묶고, 내용은 그대로 남는다', { skip: !hasBash }, () => {
  const fx = makeFixture()
  snapshot(fx, 'prod/2026-06-01', { 'ord/a.pc': 'same', 'ord/b.pc': 'v1' })
  snapshot(fx, 'prod/2026-07-01', { 'ord/a.pc': 'same', 'ord/b.pc': 'v2', 'ord/new.pc': 'new' })
  snapshot(fx, 'prod/2026-08-01', { 'ord/a.pc': 'same', 'ord/b.pc': 'v2', 'ord/new.pc': 'new' })
  snapshot(fx, 'prod/2026-09-01', { 'ord/a.pc': 'same' })

  const result = run(fx, ['--once', posix(fx.root), 'prod'])
  assert.equal(result.status, 0, result.stderr)

  const a = (d: string) => file(fx, 'prod', d, 'ord', 'a.pc')
  assert.ok(linked(a('2026-06-01'), a('2026-07-01')))
  assert.ok(linked(a('2026-07-01'), a('2026-08-01')), '이어진 날짜는 같은 inode 하나로 모인다')
  assert.ok(!linked(file(fx, 'prod/2026-06-01/ord/b.pc'), file(fx, 'prod/2026-07-01/ord/b.pc')), '내용이 다르면 묶지 않는다')
  assert.ok(linked(file(fx, 'prod/2026-07-01/ord/b.pc'), file(fx, 'prod/2026-08-01/ord/b.pc')))
  assert.equal(readFileSync(file(fx, 'prod/2026-06-01/ord/b.pc'), 'utf8'), 'v1')
  assert.equal(readFileSync(file(fx, 'prod/2026-08-01/ord/new.pc'), 'utf8'), 'new')
  assert.match(result.stdout, /끝: 새로 묶음 4개/)
})

test('최신 날짜 폴더와 날짜가 아닌 폴더는 건드리지 않는다 — 날짜 순서는 이름이 아니라 날짜로', { skip: !hasBash }, () => {
  const fx = makeFixture()
  // 이름순이면 rel_20260601 이 맨 뒤(최신)로 잘못 놓인다
  snapshot(fx, 'rel_20260601', { 'x.pc': 'A' })
  snapshot(fx, '20260701', { 'x.pc': 'B' })
  snapshot(fx, 'v2_20260801', { 'x.pc': 'B' })
  snapshot(fx, '2026-09-01', { 'x.pc': 'B' })
  snapshot(fx, 'trunk', { 'x.pc': 'B' })

  const result = run(fx, ['--once', posix(fx.root)])
  assert.equal(result.status, 0, result.stderr)

  assert.ok(linked(file(fx, '20260701/x.pc'), file(fx, 'v2_20260801/x.pc')))
  assert.ok(!linked(file(fx, 'v2_20260801/x.pc'), file(fx, '2026-09-01/x.pc')), '최신은 다음 실행에서')
  assert.ok(!linked(file(fx, '20260701/x.pc'), file(fx, 'trunk/x.pc')), '날짜 아님은 건너뛴다')
  assert.match(result.stdout, /최신 2026-09-01/)
})

test('--dry-run 은 셈만 하고 파일도 기록도 바꾸지 않는다', { skip: !hasBash }, () => {
  const fx = makeFixture()
  for (const d of ['d20260601', 'd20260701', 'd20260801']) snapshot(fx, d, { 'a.pc': 'same' })

  const result = run(fx, ['--dry-run', posix(fx.root)])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /새로 묶음 1개/)
  assert.ok(!linked(file(fx, 'd20260601/a.pc'), file(fx, 'd20260701/a.pc')))
  assert.ok(!existsSync(path.join(fx.app, '.snapshot-prune', 'done.list')))
})

test('끝낸 날짜는 다음 실행에서 건너뛰고, 새로 생긴 날짜만 본다', { skip: !hasBash }, () => {
  const fx = makeFixture()
  for (const d of ['2026-06-01', '2026-07-01', '2026-08-01']) snapshot(fx, `prod/${d}`, { 'a.pc': 'same' })
  assert.equal(run(fx, ['--once', posix(fx.root), 'prod']).status, 0)

  const again = run(fx, ['--once', posix(fx.root), 'prod'])
  assert.equal(again.status, 0, again.stderr)
  assert.doesNotMatch(again.stdout, /prod\/2026-07-01:/, '끝낸 날짜는 다시 보지 않는다')

  snapshot(fx, 'prod/2026-09-01', { 'a.pc': 'same' })
  const next = run(fx, ['--once', posix(fx.root), 'prod'])
  assert.equal(next.status, 0, next.stderr)
  assert.match(next.stdout, /prod\/2026-08-01: 새로 묶음 1개/, '어제의 최신이 오늘 묶인다')
  assert.ok(linked(file(fx, 'prod/2026-06-01/a.pc'), file(fx, 'prod/2026-08-01/a.pc')))
})

test('끊긴 실행이 남긴 임시 링크는 치운다', { skip: !hasBash }, () => {
  const fx = makeFixture()
  for (const d of ['d20260601', 'd20260701', 'd20260801']) snapshot(fx, d, { 'a.pc': 'same' })
  snapshot(fx, 'd20260701', { '.a.pc.snapshot-prune-tmp': 'same' })

  const result = run(fx, ['--once', posix(fx.root)])
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!existsSync(file(fx, 'd20260701/.a.pc.snapshot-prune-tmp')))
})

test('환경 폴더가 없으면 나머지 환경은 하고 종료 코드 1', { skip: !hasBash }, () => {
  const fx = makeFixture()
  for (const d of ['2026-06-01', '2026-07-01', '2026-08-01']) snapshot(fx, `prod/${d}`, { 'a.pc': 'same' })

  const result = run(fx, ['--once', posix(fx.root), 'test', 'prod'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /test: 폴더가 없습니다/)
  assert.ok(linked(file(fx, 'prod/2026-06-01/a.pc'), file(fx, 'prod/2026-07-01/a.pc')))
})

test('인자가 잘못되면 아무것도 하지 않고 종료 코드 2', { skip: !hasBash }, () => {
  const fx = makeFixture()
  assert.equal(run(fx, []).status, 2)
  assert.equal(run(fx, [posix(path.join(fx.root, 'missing'))]).status, 2)
  assert.equal(run(fx, ['--force', posix(fx.root)]).status, 2)
  for (const bad of ['../etc', 'prod/../..', '/etc']) {
    const result = run(fx, [posix(fx.root), bad])
    assert.equal(result.status, 2, bad)
  }
})

test('다른 실행이 잠가 두면 건너뛰고(3), 죽은 실행의 잠금은 걷어낸다', { skip: !hasBash }, async () => {
  const fx = makeFixture()
  for (const d of ['d20260601', 'd20260701', 'd20260801']) snapshot(fx, d, { 'a.pc': 'same' })
  const lock = path.join(fx.app, '.snapshot-prune', 'lock')

  // 살아 있는 bash 가 잠금을 쥐고 있게 한다 — pid 는 bash 쪽 번호여야 kill -0 이 알아본다
  const holder = spawn(bash, ['-c', `mkdir -p "${posix(lock)}" && echo $$ > "${posix(lock)}/pid" && sleep 30`])
  try {
    for (let i = 0; i < 100 && !existsSync(path.join(lock, 'pid')); i++) await new Promise((r) => setTimeout(r, 50))
    const busy = run(fx, ['--once', posix(fx.root)])
    assert.equal(busy.status, 3, busy.stderr)
    assert.ok(!linked(file(fx, 'd20260601/a.pc'), file(fx, 'd20260701/a.pc')))
  } finally {
    holder.kill()
  }

  writeFileSync(path.join(lock, 'pid'), '999999\n')
  const result = run(fx, ['--once', posix(fx.root)])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /남긴 잠금을 걷어냅니다/)
  assert.ok(!existsSync(lock), '끝나면 잠금을 푼다')
})

// ── 백그라운드 · 매일 반복 ────────────────────────────────────────────
// date · sleep 은 외부 경계라 가짜로 바꾼다. Git Bash 는 시작하면서 /usr/bin 을 PATH 앞에 붙이므로
// bash 안에서 다시 앞에 붙인다 (deploy.test.ts 와 같은 방법).
const PREPEND_STUB =
  'export PATH="$(cygpath -u "$STUB_DIR" 2>/dev/null || printf %s "$STUB_DIR"):$PATH"; exec bash "$0" "$@"'

// 시각만 06:59:00 으로 고정하고 나머지 형식은 진짜 date 에 넘긴다
const DATE_STUB = `#!/usr/bin/env bash
if [ "$1" = '+%H %M %S' ]; then echo '06 59 00'; exit; fi
PATH="\${PATH#*:}" exec date "$@"
`
// 자지 않고 몇 초를 받았는지만 남긴다. 두 번째에는 스크립트(부모)를 끝낸다 — 한 바퀴만 본다
const SLEEP_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$1" >> "$STUB_DIR/sleep.calls"
[ "$(wc -l < "$STUB_DIR/sleep.calls")" -lt 2 ] || kill -TERM "$PPID"
`

function makeStubs(fx: Fixture): string {
  const stub = path.join(path.dirname(fx.app), 'stub')
  mkdirSync(stub)
  writeFileSync(path.join(stub, 'date'), DATE_STUB, { mode: 0o755 })
  writeFileSync(path.join(stub, 'sleep'), SLEEP_STUB, { mode: 0o755 })
  return stub
}

function runWithStubs(fx: Fixture, stub: string, args: string[]) {
  return spawnSync(bash, ['-c', PREPEND_STUB, posix(path.join(fx.app, SCRIPT)), ...args], {
    encoding: 'utf8',
    env: { ...process.env, STUB_DIR: posix(stub) },
  })
}

const lines = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [])

const pidFile = (fx: Fixture): string => path.join(fx.app, '.snapshot-prune', 'loop.pid')

/** bash 의 pid 로 살아 있는지 본다 — Git Bash 의 pid 는 윈도우 pid 와 달라 node 로는 못 본다 */
const alive = (pid: string): boolean => spawnSync(bash, ['-c', `kill -0 ${pid}`]).status === 0

test('옵션 없이 부르면 지금 묶지 않고 백그라운드로 띄운 뒤 바로 돌아온다 — --status · --stop', { skip: !hasBash }, () => {
  const fx = makeFixture()
  for (const d of ['2026-06-01', '2026-07-01', '2026-08-01']) snapshot(fx, `prod/${d}`, { 'a.pc': 'same' })

  const started = run(fx, [posix(fx.root), 'prod'])
  try {
    assert.equal(started.status, 0, started.stderr)
    assert.match(started.stdout, /백그라운드에서 돕니다 \(pid \d+\)/)
    const pid = readFileSync(pidFile(fx), 'utf8').trim()
    assert.ok(alive(pid), '돌아온 뒤에도 떠 있다')
    assert.ok(!linked(file(fx, 'prod/2026-06-01/a.pc'), file(fx, 'prod/2026-07-01/a.pc')), '07:00 까지는 묶지 않는다')
    assert.match(readFileSync(path.join(fx.app, '.snapshot-prune', 'prune.log'), 'utf8'), /매일 07:00 에 돕니다/)

    const status = run(fx, ['--status'])
    assert.equal(status.status, 0, status.stderr)
    assert.match(status.stdout, new RegExp(`돌고 있습니다 \\(pid ${pid}\\)`))

    const stopped = run(fx, ['--stop'])
    assert.equal(stopped.status, 0, stopped.stderr)
    assert.ok(!alive(pid), '멈춘다')
    assert.ok(!existsSync(pidFile(fx)))
    assert.equal(run(fx, ['--status']).status, 1)
  } finally {
    run(fx, ['--stop'])
  }
})

test('다시 부르면 떠 있던 것을 멈추고 새로 띄운다', { skip: !hasBash }, () => {
  const fx = makeFixture()
  try {
    assert.equal(run(fx, [posix(fx.root)]).status, 0)
    const first = readFileSync(pidFile(fx), 'utf8').trim()
    assert.equal(run(fx, [posix(fx.root)]).status, 0)
    const second = readFileSync(pidFile(fx), 'utf8').trim()
    assert.notEqual(first, second)
    assert.ok(!alive(first), '앞의 것은 멈춘다 — 둘이 같이 돌지 않는다')
    assert.ok(alive(second))
  } finally {
    run(fx, ['--stop'])
  }
})

test('떠 있지 않을 때 --stop 은 그냥 0, --status 는 1', { skip: !hasBash }, () => {
  const fx = makeFixture()
  const stopped = run(fx, ['--stop'])
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.match(stopped.stdout, /돌고 있지 않습니다/)
  assert.equal(run(fx, ['--status']).status, 1)
})

test('--loop 는 07:00 까지 자고 한 번 돈 뒤 다시 잔다', { skip: !hasBash }, () => {
  const fx = makeFixture()
  const stub = makeStubs(fx)
  for (const d of ['2026-06-01', '2026-07-01', '2026-08-01']) snapshot(fx, `prod/${d}`, { 'a.pc': 'same' })

  const result = runWithStubs(fx, stub, ['--loop', posix(fx.root), 'prod'])

  // 06:59:00 → 07:00 까지 60초. 돌고 나서도 가짜 시각은 그대로라 다시 60초
  assert.deepEqual(lines(path.join(stub, 'sleep.calls')), ['60', '60'])
  assert.ok(linked(file(fx, 'prod/2026-06-01/a.pc'), file(fx, 'prod/2026-07-01/a.pc')), '자고 난 뒤 한 번 돈다')
  assert.equal(result.stdout.match(/시작: /g)?.length, 1)
  assert.ok(!existsSync(path.join(fx.app, '.snapshot-prune', 'lock')), '자는 동안에는 잠금을 쥐지 않는다')
})
