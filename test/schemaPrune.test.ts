import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { deleteRedundantDumps, findRedundantDumps, redundantDumps } from '../server/schemaPrune.ts'
import { isSafeEnv } from '../server/schemaPruneApi.ts'
import { clearSchemaCache, listSchemaSnapshots, readSchemaConfig } from '../server/schemaService.ts'
import { createSource, sourceKey } from '../server/source/resolve.ts'
import type { SnapshotChange, SourceConfig } from '../src/types.ts'

/**
 * 변경 없는 스키마 덤프 정리 (개발 서버 전용).
 * 지우는 기능이라 실제 폴더 위에서 무엇이 남고 무엇이 사라지는지 본다.
 */

const HEADERS = [
  '[COLUMN],TABLE_NAME,COLUMN_NAME,DATA_TYPE,DATA_LENGTH,DATA_PRECISION,DATA_SCALE,NULLABLE',
  '[CONSTRAINT],TABLE_NAME,CONSTRAINT_NAME,CONSTRAINT_TYPE,COLUMN_NAME,TO_CHAR(POSITION)',
].join('\n')

const ORD_20 = '[COLUMN],TB_ORD,ORD_NO,VARCHAR2,20,,,N'
const ORD_30 = '[COLUMN],TB_ORD,ORD_NO,VARCHAR2,30,,,N'

const cfg = readSchemaConfig(undefined) // snapshot_{env}_{date}.txt
let root = ''

/** schema-dump.sh 처럼 맨 위 # 줄에 날짜를 넣는다 — 이 줄만 다른 덤프는 "변경 없음" 이어야 한다 */
async function dump(date: string, ...lines: string[]): Promise<void> {
  const dir = path.join(root, 'prod')
  await fs.mkdir(dir, { recursive: true })
  const body = `# prod 스키마 덤프 — ${date} · APP\n\n${HEADERS}\n${lines.join('\n')}\n`
  await fs.writeFile(path.join(dir, `snapshot_prod_${date}.txt`), body, 'utf8')
}

const place = () => {
  const config: SourceConfig = { mode: 'local', root, encoding: 'auto', schemaRoot: root }
  return { source: createSource(config, process.cwd()), key: sourceKey(config, process.cwd()), root, env: 'prod' }
}

const remaining = async (): Promise<string[]> =>
  (await listSchemaSnapshots(place().source, root, 'prod', cfg)).map((s) => s.id)

beforeEach(async () => {
  clearSchemaCache()
  if (root) await fs.rm(root, { recursive: true, force: true })
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'code-diff-schema-prune-'))
  await dump('2026-10-01', ORD_20) // 처음
  await dump('2026-10-02', ORD_20) // 같음 — # 줄 날짜만 다르다
  await dump('2026-10-03', ORD_20, '[CONSTRAINT],TB_ORD,SYS_C0012,C,ORD_NO,1') // 같음 — 시스템 이름 제약은 접힌다
  await dump('2026-10-04', ORD_30) // 바뀜
  await dump('2026-10-05', ORD_30) // 같음
  await dump('2026-10-06', ORD_30) // 같음 — 하지만 최신이라 남긴다
})

after(async () => {
  clearSchemaCache()
  await fs.rm(root, { recursive: true, force: true })
})

/* ---------------- 무엇을 지우나 ---------------- */

const change = (id: string, base: string | null, n = 0): SnapshotChange => ({
  id,
  base,
  added: 0,
  removed: 0,
  modified: n,
})

test('바로 앞과 같은 덤프만 고른다 — 최신 · 가장 오래된 것 · 바뀐 덤프는 남긴다', () => {
  const changes = [
    change('2026-10-06', '2026-10-05'), // 최신 — 같아도 남긴다
    change('2026-10-05', '2026-10-04'),
    change('2026-10-04', '2026-10-03', 1),
    change('2026-10-03', '2026-10-01'),
    change('2026-10-01', null),
  ]
  assert.deepEqual(redundantDumps(changes), ['2026-10-05', '2026-10-03'])
})

test('날짜로 읽히지 않는 이름은 지우지 않는다 — 목록 끝으로 밀려 앞뒤가 날짜순이 아니다', () => {
  const changes = [change('2026-10-06', '2026-10-05'), change('2026-10-05', 'latest'), change('latest', null)]
  assert.deepEqual(redundantDumps(changes), [])
})

test('덤프가 하나뿐이거나 없으면 지울 것이 없다', () => {
  assert.deepEqual(redundantDumps([]), [])
  assert.deepEqual(redundantDumps([change('2026-10-01', null)]), [])
})

/* ---------------- 실제 폴더 ---------------- */

test('미리보기는 # 줄 날짜 · 시스템 이름 제약만 다른 덤프를 고르고 아무것도 지우지 않는다', async () => {
  assert.deepEqual(await findRedundantDumps(place(), cfg), ['2026-10-05', '2026-10-03', '2026-10-02'])
  assert.equal((await remaining()).length, 6)
})

test('지우면 변경이 생긴 날과 최신만 남는다', async () => {
  const shown = await findRedundantDumps(place(), cfg)
  const deleted = await deleteRedundantDumps(place(), cfg, shown)

  assert.deepEqual(deleted, ['2026-10-05', '2026-10-03', '2026-10-02'])
  assert.deepEqual(await remaining(), ['2026-10-06', '2026-10-04', '2026-10-01'])
  // 남은 것끼리의 변경 이력은 그대로다 — 다시 세도 지울 것이 없다
  assert.deepEqual(await findRedundantDumps(place(), cfg), [])
})

test('미리보기에서 보지 않은 날짜는 지우지 않는다 — 그사이 새 덤프가 와 예전 최신이 대상이 돼도', async () => {
  const shown = await findRedundantDumps(place(), cfg)
  await dump('2026-10-07', ORD_30) // 미리보기 뒤에 올라온 덤프 — 10-06 도 이제 지울 대상이다
  const deleted = await deleteRedundantDumps(place(), cfg, shown)

  assert.ok(!deleted.includes('2026-10-06'))
  assert.deepEqual(await remaining(), ['2026-10-07', '2026-10-06', '2026-10-04', '2026-10-01'])
})

test('화면이 보낸 날짜라도 지금 지워도 되는 것이 아니면 지우지 않는다 — 바뀐 덤프 · 최신 · 없는 날짜', async () => {
  await findRedundantDumps(place(), cfg)
  const deleted = await deleteRedundantDumps(place(), cfg, ['2026-10-04', '2026-10-06', '2026-10-01', '2026-12-31'])
  assert.deepEqual(deleted, [])
  assert.equal((await remaining()).length, 6)
})

test('일부만 골라도 된다 — 남은 같은 덤프는 다음에 다시 고를 수 있다', async () => {
  await findRedundantDumps(place(), cfg)
  assert.deepEqual(await deleteRedundantDumps(place(), cfg, ['2026-10-02']), ['2026-10-02'])
  assert.deepEqual(await findRedundantDumps(place(), cfg), ['2026-10-05', '2026-10-03'])
})

test('미리보기는 지금 파일로 다시 센다 — 같은 날짜를 다시 올려 내용이 바뀌었으면 지울 대상에서 빠진다', async () => {
  assert.ok((await findRedundantDumps(place(), cfg)).includes('2026-10-05'))
  await dump('2026-10-05', ORD_30, '[COLUMN],TB_ORD,ORD_DT,DATE,7,,,Y') // --force 로 다시 올렸다
  const shown = await findRedundantDumps(place(), cfg)
  assert.ok(!shown.includes('2026-10-05'))
})

test('다른 파일은 건드리지 않는다 — 이름 규칙에 안 맞는 파일 · 다른 환경', async () => {
  await fs.writeFile(path.join(root, 'prod', 'memo.txt'), 'keep', 'utf8')
  await fs.mkdir(path.join(root, 'test'), { recursive: true })
  await fs.writeFile(path.join(root, 'test', 'snapshot_test_2026-10-02.txt'), `${HEADERS}\n${ORD_20}\n`, 'utf8')

  await deleteRedundantDumps(place(), cfg, await findRedundantDumps(place(), cfg))
  await fs.access(path.join(root, 'prod', 'memo.txt'))
  await fs.access(path.join(root, 'test', 'snapshot_test_2026-10-02.txt'))
})

/* ---------------- 지우는 자리 ---------------- */

test('파일 이름에 경로가 섞이면 아무것도 지우지 않고 던진다', async () => {
  const { source } = place()
  await assert.rejects(source.deleteFiles(path.join(root, 'prod'), ['snapshot_prod_2026-10-02.txt', '../x']), {
    code: 'INVALID_FILE_NAME',
  })
  assert.equal((await remaining()).length, 6)
})

test('환경은 스키마 폴더 아래 상대 경로만 받는다', () => {
  assert.ok(isSafeEnv('prod'))
  assert.ok(isSafeEnv('rel/qa'))
  assert.ok(isSafeEnv('')) // 환경 폴더를 안 쓰는 경우
  assert.ok(!isSafeEnv('../prod'))
  assert.ok(!isSafeEnv('prod/..'))
  assert.ok(!isSafeEnv('/etc'))
  assert.ok(!isSafeEnv('prod\\..\\x'))
  assert.ok(!isSafeEnv('.'))
})
