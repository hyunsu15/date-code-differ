import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildHtmlReport,
  htmlReportFileName,
  type EnvReport,
  type EnvSchemaPart,
  type HtmlReportInput,
} from '../src/features/report/htmlReport.ts'
import type {
  ComparedDeclaration,
  ComparedFile,
  ComparedFunction,
  DiffStats,
  FileStatus,
  SchemaKind,
  SchemaSection,
  TableDiff,
} from '../src/types.ts'

/**
 * 환경별 HTML 보고서 — 요약표(구분 × 환경)와 상세 네 절.
 *
 * 문자열 모양이 아니라 **어느 칸에 무엇이 실리는지**를 본다 — 표를 칸 글자로 풀어 견준다.
 */

const STATS = {
  aLines: 0, bLines: 0, comparedA: 0, comparedB: 0, same: 0, modified: 0, added: 0, removed: 0,
  ignored: 0, changedLines: 0, charsA: 0, charsB: 0, commonChars: 0,
  lineSimilarity: 1, diceSimilarity: 1, charSimilarity: 1, changeRatio: 0,
} satisfies DiffStats

const fn = (name: string, status: FileStatus): ComparedFunction => ({ name, status, leftLine: 1, rightLine: 1 })

const file = (
  path: string,
  status: FileStatus,
  stats: Partial<DiffStats> = {},
  functions: ComparedFunction[] = [],
  declarations: ComparedDeclaration[] = []
): ComparedFile => ({
  path,
  name: path.split('/').pop() ?? path,
  packageName: path.split('/')[0],
  status,
  stats: { ...STATS, ...stats },
  leftSize: 1,
  rightSize: 1,
  excluded: false,
  excludedBy: null,
  functions,
  declarations,
})

const section = (kind: SchemaKind): SchemaSection => ({
  kind, rows: [], added: 0, removed: 0, modified: 0, total: 0,
  systemHidden: 0, excludedHidden: 0, excludedChanged: 0,
})

const table = (name: string, status: FileStatus, pk = false): TableDiff => ({
  name,
  status,
  sections: { column: section('column'), constraint: section('constraint'), index: section('index') },
  primaryKeyChanged: pk,
  changedKinds: [],
})

/** 컬럼 한 줄이 추가된 테이블 */
const withColumn = (name: string): TableDiff => {
  const t = table(name, 'modified')
  t.sections.column.rows = [
    { name: 'ORD_MEMO', status: 'added', left: null, right: { badge: null, value: 'VARCHAR2(200)' }, systemNamed: false },
  ]
  t.sections.column.added = 1
  return t
}

const schemaOk = (items: TableDiff[], over: Partial<Extract<EnvSchemaPart, { ok: true }>> = {}): EnvSchemaPart => ({
  ok: true,
  left: '2026-11-27',
  right: '2026-12-04',
  items,
  wanted: { left: '2026-11-27', right: '2026-12-04' },
  sameDump: false,
  ...over,
})

const TEST: EnvReport = {
  env: '테스트',
  code: {
    ok: true,
    left: '2026-11-27',
    right: '2026-12-04',
    items: [
      file('ord/ord_create.pc', 'modified', { added: 3, removed: 1 }, [
        fn('chk_base_dt', 'added'),
        fn('ord_create', 'modified'),
        fn('ord_main', 'same'),
      ]),
      file('rpt/rpt_daily.pc', 'added', { added: 40 }),
      file('ord/ord_amend.pc', 'same'),
    ],
  },
  schema: schemaOk([withColumn('TB_ORD'), table('TB_RPT', 'added'), table('TB_CUST', 'same')]),
}

const PROD: EnvReport = {
  env: '운영',
  code: { ok: true, left: '2026-11-27', right: '2026-12-04', items: [file('pay/pay_proc.pc', 'removed', { removed: 9 })] },
  schema: schemaOk([]),
}

const input = (envs: EnvReport[]): HtmlReportInput => ({
  envs,
  basis: '지난주 (2026-11-27 → 2026-12-04 시점)',
  createdAt: '2026. 12. 11. 오후 2:00:00',
})

const text = (html: string): string =>
  html
    .replace(/<sup[^>]*>.*?<\/sup>/g, '')
    .replace(/<span class="when"[^>]*>.*?<\/span>/g, '')
    .replace(/<\/(div|li)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, c: string) => String.fromCharCode(Number(c)))
    .trim()

/** 표 하나를 [줄][칸] 글자로. 칸 머리의 날짜 · 각주 표시는 뺀다 */
function tables(html: string): string[][][] {
  return [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)].map(([, body]) =>
    [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) =>
      [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(([, cell]) => text(cell))
    )
  )
}

const headings = (html: string): string[] =>
  [...html.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map(([, h]) => text(h.replace(/ <small[^>]*>.*?<\/small>/, '')))

/* ---------------- 1. 요약 ---------------- */

test('요약표 — 구분(소스 · 스키마) × 환경, 넘긴 순서대로 칸이 놓이고 동일은 세지 않는다', () => {
  const [summary] = tables(buildHtmlReport(input([TEST, PROD])))
  assert.deepEqual(summary, [
    ['구분', '테스트', '운영'],
    ['소스', '2건', '1건'],
    ['스키마', '2건', '0건'],
  ])
})

test('요약표 머리에 환경마다 실제로 견준 날짜를 적는다', () => {
  const html = buildHtmlReport(input([TEST]))
  assert.match(html, /<span class="env-name"[^>]*>테스트<\/span><span class="when"[^>]*>2026-11-27 → 2026-12-04<\/span>/)
})

test('말은 스키마 하나로 — 요약 · 상세 어디에도 DB 라는 말을 섞지 않는다', () => {
  const html = buildHtmlReport(input([TEST, PROD]))
  assert.doesNotMatch(text(html.replace(/<style>[\s\S]*?<\/style>/, '')), /DB/)
})

test('스키마를 안 써도(설정 없음) 요약은 0건 / 0건, 왜 0 인지 각주 — 상세 네 절 모양도 그대로', () => {
  const html = buildHtmlReport(input([{ ...TEST, schema: null }, { ...PROD, schema: null }]))
  const [summary] = tables(html)
  assert.deepEqual(summary[2], ['스키마', '0건', '0건'])
  assert.match(html, /<li>주1\) 스키마 위치가 설정돼 있지 않아 비교하지 않았습니다\.<\/li>/)
  assert.deepEqual(headings(html), [
    '2-1. 소스 변경 — 테스트',
    '2-2. 소스 변경 — 운영',
    '2-3. 스키마 변경 — 테스트',
    '2-4. 스키마 변경 — 운영',
  ])
  // 사유는 요약 각주에 — 상세는 다른 빈 절과 같은 말
  assert.deepEqual(tables(html)[3][1], ['변경사항 없습니다.'])
  assert.deepEqual(tables(html)[4][1], ['변경사항 없습니다.'])
})

test('요약표는 꾸미지 않는다 — 모든 칸이 같은 모양, 색 강조 없음, 각주는 주n)', () => {
  const broken: EnvReport = { ...PROD, code: { ok: false, reason: '없음' } }
  const html = buildHtmlReport(input([TEST, broken]))
  const cells = [...html.matchAll(/<td class="([^"]+)"/g)].map(([, c]) => c).slice(0, 4)
  assert.deepEqual(cells, ['num', 'num', 'num', 'num'])
  assert.match(html, /—<sup class="mark"[^>]*>주1\)<\/sup>/)
  assert.match(html, /<li>주1\) 운영 소스: 없음<\/li>/)
})

test('한 환경을 못 견줬으면 그 칸만 — 와 각주, 상세에도 사유를 적는다 (0건으로 읽히면 안 된다)', () => {
  const broken: EnvReport = { ...PROD, code: { ok: false, reason: '2026-12-04 이전 날짜가 없습니다' } }
  const html = buildHtmlReport(input([TEST, broken]))
  const [summary] = tables(html)
  assert.deepEqual(summary[1], ['소스', '2건', '—'])
  assert.match(html, /<li>주1\) 운영 소스: 2026-12-04 이전 날짜가 없습니다<\/li>/)
  assert.match(html, /비교하지 못했습니다 — 2026-12-04 이전 날짜가 없습니다/)
})

test('기간 시작 · 끝이 같은 스키마 덤프로 맞춰졌으면 — 로 두고 비교하지 않았다고 적는다', () => {
  const env = { ...TEST, schema: schemaOk([], { left: '2026-11-20', right: '2026-11-20', sameDump: true }) }
  const html = buildHtmlReport(input([env]))
  assert.deepEqual(tables(html)[0][2], ['스키마', '—'])
  assert.match(html, /<li>주1\) 테스트 스키마: 기간 안에 새 스키마 덤프가 없어 비교하지 않았습니다 \(시작 · 끝 모두 2026-11-20 덤프\)\.<\/li>/)
  assert.match(html, /class="empty"[^>]*>기간 안에 새 스키마 덤프가 없어/)
})

test('스키마 덤프 날짜가 기간과 어긋나면 어느 날짜 대신 어느 덤프를 썼는지 각주로', () => {
  const env = { ...TEST, schema: schemaOk([], { left: '2026-11-25' }) }
  const html = buildHtmlReport(input([env]))
  assert.deepEqual(tables(html)[0][2], ['스키마', '0건'])
  assert.match(html, /바로 앞 덤프로 비교했습니다 \(2026-11-27 대신 2026-11-25\)/)
})

/* ---------------- 2. 상세 ---------------- */

test('상세는 소스-테스트 · 소스-운영 · 스키마-테스트 · 스키마-운영 순', () => {
  assert.deepEqual(headings(buildHtmlReport(input([TEST, PROD]))), [
    '2-1. 소스 변경 — 테스트',
    '2-2. 소스 변경 — 운영',
    '2-3. 스키마 변경 — 테스트',
    '2-4. 스키마 변경 — 운영',
  ])
})

test('소스 상세 — 내용은 바뀐 함수만(상태를 겹쳐 적지 않는다), 함수가 없으면 상태. 비고는 비운다. 추가가 변경보다 먼저', () => {
  const [, detail] = tables(buildHtmlReport(input([TEST])))
  assert.deepEqual(detail, [
    ['소스명', '내용', '비고'],
    ['rpt/rpt_daily.pc', '추가', ''],
    ['ord/ord_create.pc', '함수 추가: chk_base_dt\n함수 변경: ord_create', ''],
  ])
})

test('스키마 상세 — 테이블마다 한 줄, 안에서 바뀐 항목을 문장으로', () => {
  const all = tables(buildHtmlReport(input([TEST])))
  const detail = all[2]
  assert.deepEqual(detail[0], ['테이블명', '내용', '비고'])
  assert.deepEqual(detail[1], ['TB_RPT', '테이블 추가\n—', ''])
  assert.deepEqual(detail[2], ['TB_ORD', '변경\n컬럼 ORD_MEMO — 추가 · VARCHAR2(200)', ''])
})

test('기본키가 바뀐 테이블은 내용의 상태 옆에 경고', () => {
  const t = withColumn('TB_PAY')
  t.primaryKeyChanged = true
  const html = buildHtmlReport(input([{ ...TEST, schema: schemaOk([t]) }]))
  assert.equal(tables(html)[2][1][1].split('\n')[0], '변경 ⚠ 기본키 변경')
})

test('바뀐 것이 없으면 소스 · 스키마 표 모두 변경사항 없습니다', () => {
  const quiet: EnvReport = { env: '운영', code: { ok: true, left: 'a', right: 'a', items: [] }, schema: schemaOk([]) }
  const all = tables(buildHtmlReport(input([quiet])))
  assert.deepEqual(all[1][1], ['변경사항 없습니다.'])
  assert.deepEqual(all[2][1], ['변경사항 없습니다.'])
})

test('상세 내용의 상태는 배지 없이 글자로', () => {
  const html = buildHtmlReport(input([TEST]))
  assert.doesNotMatch(html, /badge/)
  assert.match(html, /<div class="state"[^>]*>변경<\/div>/)
})

test('파일 · 테이블 이름의 < & 는 글자로 — 문서가 깨지거나 스크립트가 돌지 않는다', () => {
  const env: EnvReport = {
    env: '테스트',
    code: { ok: true, left: 'a', right: 'b', items: [file('x/<script>alert(1)</script>&.pc', 'added', { added: 1 })] },
    schema: null,
  }
  const html = buildHtmlReport(input([env]))
  assert.doesNotMatch(html, /<script>/)
  assert.equal(tables(html)[1][1][0], 'x/<script>alert(1)</script>&.pc')
})

test('환경 설정이 없으면(이름 빈 값) 칸 이름을 전체로', () => {
  const html = buildHtmlReport(input([{ ...TEST, env: '' }]))
  assert.deepEqual(tables(html)[0][0], ['구분', '전체'])
})

test('파일 이름 — 종류와 기간이 들어간다', () => {
  assert.equal(htmlReportFileName({ from: '20261127', to: '20261204' }), '변경보고서_환경별_2026-11-27_2026-12-04.html')
})

test('헤더처럼 함수가 없어도 바뀐 함수 선언 · 타입 · 매크로를 무리별로 적는다', () => {
  const header = file('ord/ord_common.h', 'modified', {}, [], [
    { kind: 'macro', name: 'ERR_ISIN_LMT', status: 'added' },
    { kind: 'type', name: 'ORD_REQ', status: 'modified' },
    { kind: 'macro', name: 'ERR_OLD', status: 'removed' },
    { kind: 'prototype', name: 'chk_isin_limit', status: 'added' },
  ])
  const env: EnvReport = { env: '테스트', code: { ok: true, left: 'a', right: 'b', items: [header] }, schema: null }
  assert.deepEqual(tables(buildHtmlReport(input([env])))[1][1], [
    'ord/ord_common.h',
    '함수 선언 추가: chk_isin_limit\n타입 변경: ORD_REQ\n매크로 추가: ERR_ISIN_LMT\n매크로 삭제: ERR_OLD',
    '',
  ])
})

test('함수와 선언이 함께 바뀐 파일은 함수가 먼저', () => {
  const pc = file('a.pc', 'modified', {}, [fn('run', 'modified')], [{ kind: 'macro', name: 'MAX', status: 'modified' }])
  const env: EnvReport = { env: '테스트', code: { ok: true, left: 'a', right: 'b', items: [pc] }, schema: null }
  assert.equal(tables(buildHtmlReport(input([env])))[1][1][1], '함수 변경: run\n매크로 변경: MAX')
})

test('소스명 · 테이블명 칸은 같은 폭(25자 남짓)으로 좁게', () => {
  const html = buildHtmlReport(input([TEST]))
  assert.match(html, /<col class="c-name" style="width:230px">[\s\S]*?<th[^>]*>소스명/)
  assert.match(html, /<col class="c-name" style="width:230px">[\s\S]*?<th[^>]*>테이블명/)
})

test('스타일은 태그마다 넣는다 — 메일 본문 · 그룹웨어가 <style> 을 버려도 모양이 남는다', () => {
  // 운영 소스를 못 견줘 각주(sup)도 생기게 한다
  const html = buildHtmlReport(input([TEST, { ...PROD, code: { ok: false, reason: '없음' } }]))
  // <style> 에는 태그 안에 못 넣는 인쇄 규칙만
  const [, block] = html.match(/<style>([\s\S]*?)<\/style>/) ?? []
  assert.match(block, /^\s*@media print \{[\s\S]*\}\s*$/)
  assert.doesNotMatch(block.replace(/@media print \{([\s\S]*)\}\s*$/, ''), /\{/)

  // 모양을 내는 요소에는 모두 style 이 붙는다
  for (const tag of ['body', 'h1', 'h2', 'h3', 'table', 'th', 'td', 'col class="c-name"', 'sup']) {
    const open = [...html.matchAll(new RegExp(`<${tag}(?=[\\s>])[^>]*>`, 'g'))].map(([m]) => m)
    assert.ok(open.length > 0, tag)
    for (const m of open) assert.match(m, / style="[^"]+"/, m)
  }
  // 요약표 칸은 가운데 · 상세 칸은 왼쪽 — 클래스가 아니라 태그 안의 값으로
  assert.match(html, /<td class="num" style="[^"]*text-align:center/)
  assert.match(html, /<td class="name" style="[^"]*text-align:left[^"]*monospace/)
})

test('요약표 맨 왼쪽 · 맨 오른쪽 칸은 바깥 세로선을 뺀다', () => {
  const html = buildHtmlReport(input([TEST, PROD]))
  const summary = html.match(/<table class="summary"[\s\S]*?<\/table>/)?.[0] ?? ''
  for (const [, row] of summary.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<t[hd] [^>]*style="([^"]*)"/g)].map(([, css]) => css)
    assert.equal(cells.length, 3)
    assert.match(cells[0], /border-left:none/)
    assert.doesNotMatch(cells[1], /border-(left|right):none/)
    assert.match(cells[2], /border-right:none/)
  }
})
