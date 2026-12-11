import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadEnvReports,
  reportEnvOrder,
  reportRange,
  type EnvReportArgs,
} from '../src/features/report/envReport.ts'
import { snapshotSortKey } from '../src/lib/fileTypes.ts'
import type { ComparedFile, ComparisonResponse, SchemaComparisonResponse, DiffStats, EnvFolder, FileStatus, SourceConfig } from '../src/types.ts'

/**
 * 환경별 보고서에 넣을 것을 읽는 순서 — 기간 정하기 → 환경마다 날짜 고르기 → 비교 → 접기.
 * 서버는 바깥 경계라 `fetch` 만 갈아 끼운다.
 */

/* ---------------- 기간 ---------------- */

test('지난주 버튼으로 골랐으면 기간은 두 금요일', () => {
  const range = reportRange({ kind: 'lastWeek' }, { left: '2026-11-20', right: '2026-12-01' }, new Date(2026, 11, 11))
  assert.deepEqual(range, { from: '20261127', to: '20261204' })
})

test('그 밖에는 지금 비교한 두 날짜 — 거꾸로면 앞 → 뒤로 바로잡는다', () => {
  const today = new Date(2026, 11, 11)
  assert.deepEqual(reportRange({ kind: 'auto' }, { left: '2026-11-02', right: '2026-11-09' }, today), {
    from: '20261102',
    to: '20261109',
  })
  assert.deepEqual(reportRange({ kind: 'auto' }, { left: '20261109', right: '20261102' }, today), {
    from: '20261102',
    to: '20261109',
  })
})

test('폴더 이름에서 날짜를 못 읽으면 다른 환경에 맞출 수 없다 — null', () => {
  assert.equal(reportRange({ kind: 'auto' }, { left: 'release_a', right: '2026-11-09' }, new Date()), null)
})

test('칸 순서는 설정의 거꾸로 — 운영 · 테스트 로 적혀 있으면 테스트 · 운영', () => {
  const envs: EnvFolder[] = [
    { id: 'prod', label: '운영', path: 'prod' },
    { id: 'test', label: '테스트', path: 'test' },
  ]
  assert.deepEqual(reportEnvOrder(envs).map((e) => e.label), ['테스트', '운영'])
  assert.deepEqual(envs.map((e) => e.label), ['운영', '테스트']) // 받은 배열은 건드리지 않는다
})

/* ---------------- 읽기 ---------------- */

const STATS = {
  aLines: 0, bLines: 0, comparedA: 0, comparedB: 0, same: 0, modified: 0, added: 0, removed: 0,
  ignored: 0, changedLines: 0, charsA: 0, charsB: 0, commonChars: 0,
  lineSimilarity: 1, diceSimilarity: 1, charSimilarity: 1, changeRatio: 0,
} satisfies DiffStats

const file = (path: string, status: FileStatus): ComparedFile => ({
  path, name: path, packageName: '', status, stats: STATS, leftSize: 1, rightSize: 1,
  excluded: false, excludedBy: null, functions: [], declarations: [],
})

const snap = (id: string) => ({ id, sortKey: snapshotSortKey(id), fileCount: 1, packageCount: 1 })

const SOURCE: SourceConfig = { mode: 'local', root: 'release', encoding: 'auto' }

/** 환경 폴더(루트 뒤 경로)마다 날짜 목록(최신순)과 비교 결과 */
let folders: Record<string, string[]>
let files: Record<string, ComparedFile[]>
/** 환경 폴더마다 스키마 덤프 날짜(최신순) */
let dumps: Record<string, string[]>
/** 서버에 간 비교 요청 — `루트 날짜→날짜` */
let compared: string[]

beforeEach(() => {
  folders = {}
  files = {}
  dumps = {}
  compared = []
  ;(globalThis as { window?: unknown }).window = { location: { origin: 'http://localhost' } }
  globalThis.fetch = (async (input: URL | string) => {
    const url = new URL(String(input))
    const root = url.searchParams.get('root') ?? url.searchParams.get('leftRoot') ?? ''
    const env = url.searchParams.get('leftEnv') ?? ''
    if (url.pathname.endsWith('/schemas/snapshots')) {
      const items = (dumps[env] ?? []).map((id) => ({ id, sortKey: snapshotSortKey(id) }))
      return Response.json({ root: '', left: items, right: items })
    }
    if (url.pathname.endsWith('/schemas')) {
      const left = url.searchParams.get('left') ?? ''
      const right = url.searchParams.get('right') ?? ''
      compared.push(`schema ${env} ${left}→${right}`)
      const body: SchemaComparisonResponse = {
        left, right, leftDescription: '', rightDescription: '', tables: [],
        malformed: 0, malformedSample: [], malformedHint: '',
        exclude: { file: '', rules: [], error: null },
      }
      return Response.json(body)
    }
    if (url.pathname.endsWith('/snapshots')) {
      if (!(root in folders)) return Response.json({ code: 'NOT_FOUND', message: `${root} 없음` }, { status: 404 })
      return Response.json({ root, items: folders[root].map(snap) })
    }
    const left = url.searchParams.get('left')
    const right = url.searchParams.get('right')
    compared.push(`${root} ${left}→${right}`)
    const body: ComparisonResponse = {
      left: left ?? '',
      right: right ?? '',
      packages: [],
      files: files[root] ?? [],
      skipped: 0,
      exclude: { file: '', rules: 0, files: 0, changed: 0, error: null },
    }
    return Response.json(body)
  }) as typeof fetch
})

const TEST_ENV: EnvFolder = { id: 'test', label: '테스트', path: 'test' }
const PROD_ENV: EnvFolder = { id: 'prod', label: '운영', path: 'prod' }

const args = (over: Partial<EnvReportArgs> = {}): EnvReportArgs => ({
  base: SOURCE,
  envs: [TEST_ENV, PROD_ENV],
  range: { from: '20261127', to: '20261204' },
  options: {
    ignoreWhitespace: false, ignoreCase: false, ignoreBlankLines: false,
    ignoreComments: false, ignoreAuthor: false, ignoreDeadCode: false,
  },
  myExclude: '',
  mySchemaExclude: '',
  schemaConfigured: false,
  known: null,
  ...over,
})

test('환경마다 그 날 깔려 있던 날짜(없으면 바로 앞 날짜)로 따로 견준다', async () => {
  folders['release/test'] = ['2026-12-03', '2026-11-27', '2026-11-20']
  folders['release/prod'] = ['2026-12-04', '2026-11-26']
  files['release/test'] = [file('a.pc', 'modified'), file('b.pc', 'same')]
  files['release/prod'] = [file('c.pc', 'added')]

  const [test, prod] = await loadEnvReports(args())
  assert.deepEqual(compared.sort(), ['release/prod 2026-11-26→2026-12-04', 'release/test 2026-11-27→2026-12-03'])
  assert.equal(test.env, '테스트')
  assert.deepEqual(test.code.ok && test.code.items.map((f) => f.path), ['a.pc', 'b.pc'])
  assert.deepEqual(prod.code.ok && [prod.code.left, prod.code.right], ['2026-11-26', '2026-12-04'])
  assert.equal(test.schema, null) // 스키마 설정이 없으면 읽지도 않는다
})

test('기간 안에 새 날짜 폴더가 없으면 묻지 않고 0건', async () => {
  folders['release/test'] = ['2026-11-25']
  folders['release/prod'] = ['2026-11-25']
  const [test] = await loadEnvReports(args())
  assert.deepEqual(compared, [])
  assert.deepEqual(test.code, { ok: true, left: '2026-11-25', right: '2026-11-25', items: [] })
})

test('화면에 이미 있는 비교(같은 환경 · 같은 날짜)는 다시 묻지 않고 그대로 쓴다', async () => {
  folders['release/test'] = ['2026-12-04', '2026-11-27']
  folders['release/prod'] = ['2026-12-04', '2026-11-27']
  const mine = [file('shown.pc', 'modified')]
  const [test] = await loadEnvReports(
    args({ known: { envPath: 'test', left: '2026-11-27', right: '2026-12-04', files: mine } })
  )
  assert.deepEqual(compared, ['release/prod 2026-11-27→2026-12-04'])
  assert.deepEqual(test.code.ok && test.code.items, mine)
})

test('내 제외 목록에 걸린 파일은 뺀다 — 숫자가 화면과 같아야 한다', async () => {
  folders['release/test'] = ['2026-12-04', '2026-11-27']
  files['release/test'] = [file('ord/a.pc', 'modified'), file('tmp/b_bak.pc', 'modified')]
  const [test] = await loadEnvReports(args({ envs: [TEST_ENV], myExclude: '*_bak.pc' }))
  assert.deepEqual(test.code.ok && test.code.items.map((f) => f.path), ['ord/a.pc'])
})

test('한 환경이 실패해도 다른 환경은 실리고, 실패한 칸에는 사유가 남는다', async () => {
  folders['release/test'] = ['2026-12-04', '2026-11-27']
  // 운영 폴더 없음 → 404
  const [test, prod] = await loadEnvReports(args())
  assert.equal(test.code.ok, true)
  assert.deepEqual(prod.code, { ok: false, reason: 'release/prod 없음' })
})

test('기간 끝보다 앞선 날짜 폴더가 없으면 사유로', async () => {
  folders['release/test'] = ['2026-12-10']
  const [test] = await loadEnvReports(args({ envs: [TEST_ENV] }))
  assert.deepEqual(test.code, { ok: false, reason: '2026-12-04 이전 날짜가 없습니다' })
})

test('환경 설정이 없으면 루트를 한 칸으로', async () => {
  folders['release'] = ['2026-12-04', '2026-11-27']
  const reports = await loadEnvReports(args({ envs: [] }))
  assert.equal(reports.length, 1)
  assert.equal(reports[0].env, '')
  assert.deepEqual(compared, ['release 2026-11-27→2026-12-04'])
})

test('스키마 덤프도 같은 규칙(그날 또는 바로 앞)으로 고르고, 기간 날짜를 맞춰 달라던 날짜로 남긴다', async () => {
  folders['release/test'] = ['2026-12-04', '2026-11-27']
  dumps['test'] = ['2026-12-05', '2026-12-01', '2026-11-25']
  const [test] = await loadEnvReports(args({ envs: [TEST_ENV], schemaConfigured: true }))
  assert.ok(compared.includes('schema test 2026-11-25→2026-12-01'))
  assert.deepEqual(test.schema, {
    ok: true,
    left: '2026-11-25',
    right: '2026-12-01',
    items: [],
    wanted: { left: '2026-11-27', right: '2026-12-04' },
    sameDump: false,
  })
})

test('기간 안에 새 스키마 덤프가 없으면 비교하지 않았다고 (sameDump)', async () => {
  folders['release/test'] = ['2026-12-04', '2026-11-27']
  dumps['test'] = ['2026-11-20']
  const [test] = await loadEnvReports(args({ envs: [TEST_ENV], schemaConfigured: true }))
  assert.equal(test.schema?.ok && test.schema.sameDump, true)
  assert.ok(!compared.some((c) => c.startsWith('schema')))
})
