import { changeLegend, schemaChangeRows, sideNames } from '../schema/schemaWording.ts'
import {
  DECLARATION_LABEL,
  STATUS_LABEL,
  type ComparedFile,
  type DeclarationKind,
  type FileStatus,
  type TableDiff,
} from '../../types.ts'

/**
 * **환경별** 변경 보고서를 HTML 한 장으로 만든다 — 브라우저로 열어 보거나 인쇄(PDF)해 돌린다.
 *
 * md 보고서(`report.ts`)는 지금 화면의 **좌 ↔ 우 한 쌍**을 적는다. 이 보고서는 질문이 다르다 —
 * "같은 기간에 **테스트에서는** 무엇이, **운영에서는** 무엇이 바뀌었나". 그래서 환경마다
 * 같은 기간을 따로 견준 결과를 받아 칸으로 나란히 놓는다.
 *
 *   1. 변경사항 요약 — 구분(소스 · 스키마) × 환경, 건수만
 *   2. 상세내용     — 소스 변경-테스트 · 소스 변경-운영 · 스키마 변경-테스트 · 스키마 변경-운영
 *
 * **말은 `스키마` 하나로 쓴다** (`DB` 를 섞지 않는다). 화면 탭 · md 보고서 · 설정이 모두 스키마이고,
 * 이 도구가 보는 것은 테이블 정의(컬럼 · 제약 · 인덱스)뿐이라 `DB 변경` 은 데이터 변경으로도 읽힌다.
 *
 * 숫자 기준은 md 보고서와 같다 — 제외 목록(팀 · 내 목록)에 걸린 것은 호출하는 쪽이 빼서 넘긴다.
 * 소스 본문은 넣지 않는다(돌아다니는 문서에 코드가 실리지 않게).
 */

/** 한 환경 · 한 종류의 결과. 못 견줬으면 왜인지 */
export type EnvPart<T> =
  | { ok: true; left: string; right: string; items: T[] }
  | { ok: false; reason: string }

/** 스키마는 덤프 날짜가 소스와 어긋날 수 있다 — 어긋났으면 적는다 (`report.ts` 의 `SchemaReportPart` 와 같은 뜻) */
export type EnvSchemaPart =
  | {
      ok: true
      left: string
      right: string
      items: TableDiff[]
      /** 맞춰 달라고 한 날짜 (= 그 환경의 소스 날짜) */
      wanted: { left: string; right: string }
      /** 두 날짜가 같은 덤프로 맞춰져 견주지 않았다 — 0건이 아니라 "비교 못 함" */
      sameDump: boolean
    }
  | { ok: false; reason: string }

export interface EnvReport {
  /** 환경 이름 (`테스트`). 환경 설정이 없으면 빈 문자열 */
  env: string
  code: EnvPart<ComparedFile>
  /** 스키마 위치가 설정돼 있지 않으면 null — 요약은 0건(각주로 사유), 상세 절은 사유 한 줄 */
  schema: EnvSchemaPart | null
}

export interface HtmlReportInput {
  /** 칸 순서 그대로 */
  envs: EnvReport[]
  /** 무엇을 기준으로 날짜를 골랐나 — `지난주 (2026-11-27 → 2026-12-04 시점)` */
  basis: string
  /** 만든 시각 (화면에 그대로 적는다). 시계는 호출하는 쪽이 읽는다 */
  createdAt: string
}

const TITLE = '소스 · 스키마 변경 보고서'

const STATUS_ORDER: Record<FileStatus, number> = { added: 0, removed: 1, modified: 2, same: 3 }

const num = (n: number): string => n.toLocaleString('ko-KR')

/** HTML 에 넣을 글자 — 파일 · 테이블 이름에 `<` `&` 가 섞여도 문서가 깨지지 않게 */
export const esc = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** 환경 이름이 없으면(환경 설정 없음) 칸 머리를 비워 두지 않는다 */
const envName = (env: string): string => env || '전체'

const period = (left: string, right: string): string => (left === right ? left : `${left} → ${right}`)

const changed = <T extends { status: FileStatus }>(items: readonly T[]): T[] =>
  items.filter((item) => item.status !== 'same')

/** 상세 표에서 바뀐 것이 없을 때의 말 — 소스 · 스키마 모두 같다 */
const NO_CHANGE = '변경사항 없습니다.'

/* ---------------- 스타일 ---------------- */

/**
 * 스타일은 **태그마다 `style="…"` 로 넣는다** — 메일 본문에 붙이거나 그룹웨어 편집기에 올리면
 * `<head>` 의 `<style>` 은 통째로 버려지는 일이 흔하다. 태그 안에 있으면 브라우저 · 첨부 · 본문 어디서나 같은 모양이다.
 * 고칠 곳은 여기 한 군데다. `class` 는 남겨 두지만 모양에는 쓰지 않는다(무엇인지 알아보는 이름일 뿐).
 *
 * 값 안에서는 큰따옴표를 쓰지 않는다 — `style="…"` 가 거기서 끊긴다 (글꼴 이름은 작은따옴표로).
 * `<style>` 에는 태그 안에 넣을 수 없는 인쇄 규칙(`PRINT_STYLE`)만 남긴다 — 메일이 지워도 화면 모양은 그대로다.
 */
const LINE = '1px solid #c7c7cc'
const SUM_LINE = '1px solid #b0b0b5'
const DARK_LINE = '#222'
const MUTED = 'color:#555'
const KEEP_COLOR = '-webkit-print-color-adjust:exact;print-color-adjust:exact'

const S = {
  html: 'color-scheme:light',
  body:
    'box-sizing:border-box;margin:0 auto;max-width:1080px;padding:32px 24px 48px;color:#1d1d1f;background:#fff;' +
    "font:14px/1.6 -apple-system,'Segoe UI','Malgun Gothic','Apple SD Gothic Neo',sans-serif",
  h1: 'font-size:22px;margin:0 0 4px',
  h2: 'font-size:18px;margin:32px 0 12px;padding-bottom:6px;border-bottom:2px solid #1d1d1f',
  h3: 'font-size:15px;margin:24px 0 8px',
  small: `font-weight:400;${MUTED}`,
  meta: `margin:0;${MUTED};font-size:13px`,

  // 요약표 — 꾸미지 않는다: 굵은 위아래 선과 옅은 머리 바탕만
  summary: `border-collapse:collapse;table-layout:fixed;border-top:2px solid ${DARK_LINE};border-bottom:2px solid ${DARK_LINE}`,
  sumKindCol: 'width:120px',
  sumEnvCol: 'width:190px',
  sumCell: `border:${SUM_LINE};text-align:center;vertical-align:middle;padding:10px 12px;font-size:15px`,
  sumHead: `background:#eef0f3;font-weight:700;border-bottom:1px solid ${DARK_LINE};${KEEP_COLOR}`,
  sumRowHead: `background:#f7f8fa;font-weight:700;${KEEP_COLOR}`,
  envName: 'display:block',
  when: `display:block;margin-top:2px;font-size:12px;font-weight:400;${MUTED}`,
  num: 'font-variant-numeric:tabular-nums',
  // 각주 표시는 글자 뒤에 붙이되 자리를 차지하지 않게 — 숫자가 칸 가운데에서 밀리지 않는다
  mark: 'position:absolute;margin:-2px 0 0 2px;font-size:10px;font-weight:400;color:#333',
  notes: `${MUTED};font-size:13px;margin:8px 0 0;padding-left:0;list-style:none`,

  // 상세표
  detail: 'width:100%;border-collapse:collapse;table-layout:fixed',
  nameCol: 'width:230px',
  noteCol: 'width:160px',
  cell: `border:${LINE};padding:8px 10px;text-align:left;vertical-align:top`,
  head: `background:#f2f2f7;${KEEP_COLOR}`,
  name: "font-family:Consolas,'D2Coding',monospace;word-break:break-all",
  state: 'font-weight:600',
  list: 'margin:0;padding-left:18px',
  empty: `${MUTED};text-align:center`,
  legend: `${MUTED};font-size:13px;margin:0 0 6px`,
  warn: 'color:#c62828;font-size:12px;font-weight:600',
} as const

/** ` style="…"` — 여러 개를 이어 붙인다. 빈 값 · false 는 건너뛴다 */
const st = (...parts: (string | false)[]): string => ` style="${parts.filter(Boolean).join(';')}"`

/** 요약표 맨 왼쪽 · 맨 오른쪽 칸은 바깥 세로선을 뺀다 (위아래 굵은 선만 남게) */
const edge = (index: number, last: number): string | false =>
  (index === 0 && 'border-left:none') || (index === last && 'border-right:none')

/** 인쇄(A4)에서도 그대로 읽히게 — 표 머리 반복 · 행이 쪽 사이에서 갈리지 않게. 태그 안에 넣을 수 없어 여기에만 */
const PRINT_STYLE = `
@media print {
  body { padding: 0 !important; max-width: none !important; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  h2, h3 { break-after: avoid; }
}
`

/* ---------------- 1. 요약 ---------------- */

/**
 * 요약 칸 하나. 못 견줬으면 건수 대신 `—` 와 각주.
 * 공식 자리에 내는 표라 **꾸미지 않는다** — 색 · 큰 글자 없이 모든 칸을 같은 글꼴로 가운데에,
 * 굵은 위아래 선과 옅은 머리 바탕만으로 정돈한다. 각주 표시도 `주1)` 처럼 문서 관례대로.
 */
interface SummaryCell {
  count: number | null
  note: string | null
}

function codeCell(part: EnvPart<ComparedFile>): SummaryCell {
  if (!part.ok) return { count: null, note: part.reason }
  return { count: changed(part.items).length, note: null }
}

/**
 * 스키마 덤프 날짜가 기간과 어긋났을 때의 설명. 덤프는 소스 날짜 폴더와 같은 규칙(그날 또는 바로 앞)으로
 * 고른다(`envReport.ts`) — md 보고서 · 스키마 탭의 `matchSchemaDate` 와 같은 규칙이다.
 * 같은 덤프로 맞춰졌으면 건수 대신 `—` — 기간 안에 덤프가 없어 견주지 못한 것이지 0건이 아니다.
 */
const sameDumpText = (dump: string): string =>
  `기간 안에 새 스키마 덤프가 없어 비교하지 않았습니다 (시작 · 끝 모두 ${dump} 덤프).`

/** 스키마 위치를 설정하지 않았을 때 — 요약 줄 · 상세 절은 그대로 두고(0건) 왜 0 인지 적는다 */
const NO_SCHEMA = '스키마 위치가 설정돼 있지 않아 비교하지 않았습니다.'

function schemaCell(part: EnvSchemaPart): SummaryCell {
  if (!part.ok) return { count: null, note: part.reason }
  if (part.sameDump) return { count: null, note: sameDumpText(part.left) }
  const swaps = [
    [part.wanted.left, part.left],
    [part.wanted.right, part.right],
  ]
    .filter(([wanted, used]) => wanted && wanted !== used)
    .map(([wanted, used]) => `${wanted} 대신 ${used}`)
  const unique = [...new Set(swaps)]
  const note = unique.length > 0 ? `그 날짜의 스키마 덤프가 없어 바로 앞 덤프로 비교했습니다 (${unique.join(', ')}).` : null
  return { count: changed(part.items).length, note }
}

function summary(input: HtmlReportInput): string {
  const notes: string[] = []
  const mark = (note: string): string => {
    notes.push(note)
    return `<sup class="mark"${st(S.mark)}>주${notes.length})</sup>`
  }
  // 칸 번호 — 0 이 구분 칸, 마지막이 맨 오른쪽 환경
  const last = input.envs.length
  const cellHtml = (cell: SummaryCell, env: string, kind: string, index: number): string => {
    const sup = cell.note ? mark(`${envName(env)} ${kind}: ${cell.note}`) : ''
    const text = cell.count === null ? '—' : `${num(cell.count)}건`
    return `<td class="num"${st(S.sumCell, S.num, edge(index, last))}>${text}${sup}</td>`
  }
  const rowHead = (text: string): string =>
    `<th scope="row"${st(S.sumCell, S.sumRowHead, edge(0, last))}>${text}</th>`

  const cols = input.envs.map(() => `<col class="env"${st(S.sumEnvCol)}>`).join('')
  const head = input.envs
    .map((e, i) => {
      const when = e.code.ok ? `<span class="when"${st(S.when)}>${esc(period(e.code.left, e.code.right))}</span>` : ''
      return `<th scope="col"${st(S.sumCell, S.sumHead, edge(i + 1, last))}><span class="env-name"${st(S.envName)}>${esc(envName(e.env))}</span>${when}</th>`
    })
    .join('')
  const codeRow = input.envs.map((e, i) => cellHtml(codeCell(e.code), e.env, '소스', i + 1)).join('')
  // 스키마를 안 써도 줄은 둔다 — 요약표 모양이 늘 같아야 문서끼리 견주기 쉽다
  const schemaUsed = input.envs.some((e) => e.schema)
  const schemaHead = schemaUsed ? '스키마' : `스키마${mark(NO_SCHEMA)}`
  const schemaRow = input.envs
    .map((e, i) =>
      cellHtml(e.schema ? schemaCell(e.schema) : { count: 0, note: null }, e.env, '스키마', i + 1)
    )
    .join('')

  const noteList =
    notes.length > 0
      ? `<ul class="notes"${st(S.notes)}>${notes.map((n, i) => `<li>주${i + 1}) ${esc(n)}</li>`).join('')}</ul>`
      : ''

  return [
    `<h2${st(S.h2)}>1. 변경사항 요약</h2>`,
    `<table class="summary"${st(S.summary)}>`,
    `<colgroup><col class="kind"${st(S.sumKindCol)}>${cols}</colgroup>`,
    `<thead><tr><th scope="col"${st(S.sumCell, S.sumHead, edge(0, last))}>구분</th>${head}</tr></thead>`,
    `<tbody><tr>${rowHead('소스')}${codeRow}</tr><tr>${rowHead(schemaHead)}${schemaRow}</tr></tbody>`,
    '</table>',
    noteList,
  ].join('\n')
}

/* ---------------- 2. 상세 ---------------- */

/** 내용 칸의 무리 순서 — 함수 → 함수 선언 → 타입 → 매크로. 무리 안에서는 추가 → 삭제 → 변경 */
const DETAIL_GROUPS: { label: string; pick: (file: ComparedFile) => { name: string; status: FileStatus }[] }[] = [
  { label: '함수', pick: (f) => changed(f.functions) },
  ...(['prototype', 'type', 'macro'] as const satisfies readonly DeclarationKind[]).map((kind) => ({
    label: DECLARATION_LABEL[kind],
    pick: (f: ComparedFile) => f.declarations.filter((d) => d.kind === kind),
  })),
]

/**
 * 소스 한 건의 "내용" — 바뀐 **함수**와 함수 밖에서 바뀐 **함수 선언 · 타입 · 매크로**를 상태별로
 * (`함수 추가: …` · `매크로 변경: …`). 헤더(`.h`)는 함수가 없어 뒤엣것이 있어야 무엇이 바뀌었는지 보인다.
 * 이름을 하나도 못 찾은 파일(본문 밖 주석 · 전역 변수만 바뀜 등)만 파일 상태(추가 · 삭제 · 변경)를 적는다 —
 * 둘 다 적으면 `추가` / `함수 추가:` 처럼 같은 말이 겹쳐 읽힌다.
 */
function fileDetail(file: ComparedFile): string {
  const lines: string[] = []
  for (const group of DETAIL_GROUPS) {
    const items = group.pick(file)
    for (const status of ['added', 'removed', 'modified'] as const) {
      const names = items.filter((d) => d.status === status).map((d) => d.name)
      if (names.length > 0) lines.push(`<div>${esc(`${group.label} ${STATUS_LABEL[status]}: ${names.join(', ')}`)}</div>`)
    }
  }
  return lines.length > 0 ? lines.join('') : `<div class="state"${st(S.state)}>${esc(STATUS_LABEL[file.status])}</div>`
}

/**
 * 상세 표 네 개의 칸 너비 — 빈 표도 줄이 맞는다.
 * 소스명 · 테이블명은 25자 남짓이 한 줄에 들어가는 폭으로 좁게 두고 남는 폭을 내용에 준다.
 * 더 긴 경로는 칸 안에서 줄을 바꾼다(`word-break`).
 */
const DETAIL_COLS = `<colgroup><col class="c-name"${st(S.nameCol)}><col><col class="c-note"${st(S.noteCol)}></colgroup>`

/** 비고는 비워 둔다 — 받은 사람이 인쇄본에 손으로 적는 칸이다 */
const NOTE_CELL = `<td class="note"${st(S.cell)}></td>`

const emptyRow = (cols: number, text: string): string =>
  `<tr><td colspan="${cols}" class="empty"${st(S.cell, S.empty)}>${esc(text)}</td></tr>`

/** 상세 표 — 머리 세 칸(이름 · 내용 · 비고)과 본문 */
const detailTable = (nameHead: string, body: string): string =>
  `<table class="detail"${st(S.detail)}>${DETAIL_COLS}<thead><tr>` +
  [nameHead, '내용', '비고'].map((h) => `<th${st(S.cell, S.head)}>${h}</th>`).join('') +
  `</tr></thead><tbody>${body}</tbody></table>`

/** 상세 절 제목 — `2-1. 소스 변경 — 테스트 <small>기간</small>` */
const sectionHead = (title: string, when: string): string =>
  `<h3${st(S.h3)}>${title}${when ? ` <small${st(S.small)}>${esc(when)}</small>` : ''}</h3>`

/** 이름 칸 — 경로 · 테이블 이름은 고정폭, 길면 칸 안에서 줄을 바꾼다 */
const nameCell = (name: string): string => `<td class="name"${st(S.cell, S.name)}>${esc(name)}</td>`

function codeSection(no: string, env: EnvReport): string {
  const part = env.code
  const head = sectionHead(`${no} 소스 변경 — ${esc(envName(env.env))}`, part.ok ? period(part.left, part.right) : '')
  const table = (body: string): string => detailTable('소스명', body)

  if (!part.ok) return `${head}\n${table(emptyRow(3, `비교하지 못했습니다 — ${part.reason}`))}`
  const files = changed(part.items).sort(
    (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.path.localeCompare(b.path)
  )
  if (files.length === 0) return `${head}\n${table(emptyRow(3, NO_CHANGE))}`

  const rows = files.map(
    (f) => `<tr>${nameCell(f.path)}<td${st(S.cell)}>${fileDetail(f)}</td>${NOTE_CELL}</tr>`
  )
  return `${head}\n${table(rows.join(''))}`
}

/** 테이블마다 한 줄 — 안에서 바뀐 항목을 문장으로 (`schemaWording.ts` 의 `schemaChangeRows` 를 테이블별로 묶는다) */
function schemaRows(tables: readonly TableDiff[]): string[] {
  const byTable = new Map<string, string[]>()
  for (const [table, kind, name, detail, status] of schemaChangeRows(tables)) {
    const line = kind === '테이블' ? detail : `${kind} ${name} — ${status} · ${detail}`
    byTable.set(table, [...(byTable.get(table) ?? []), line])
  }
  const statusOf = new Map(tables.map((t) => [t.name, t]))
  return [...byTable].map(([name, lines]) => {
    const t = statusOf.get(name)
    const status = t?.status ?? 'modified'
    const pk = t?.primaryKeyChanged ? ` <span class="warn"${st(S.warn)}>⚠ 기본키 변경</span>` : ''
    const label = status === 'modified' ? STATUS_LABEL.modified : `테이블 ${STATUS_LABEL[status]}`
    const items = `<ul${st(S.list)}>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    return `<tr>${nameCell(name)}<td${st(S.cell)}><div class="state"${st(S.state)}>${esc(label)}${pk}</div>${items}</td>${NOTE_CELL}</tr>`
  })
}

function schemaSection(no: string, env: EnvReport, part: EnvSchemaPart | null): string {
  const when = part?.ok && !part.sameDump ? period(part.left, part.right) : ''
  const head = sectionHead(`${no} 스키마 변경 — ${esc(envName(env.env))}`, when)
  const table = (body: string): string => detailTable('테이블명', body)

  // 설정이 없어 0건 — 사유는 요약표 각주가 말한다. 상세는 다른 빈 절과 같은 말로
  if (!part) return `${head}\n${table(emptyRow(3, NO_CHANGE))}`
  if (!part.ok) return `${head}\n${table(emptyRow(3, `비교하지 못했습니다 — ${part.reason}`))}`
  if (part.sameDump) {
    return `${head}\n${table(emptyRow(3, sameDumpText(part.left)))}`
  }
  const rows = schemaRows(part.items)
  if (rows.length === 0) return `${head}\n${table(emptyRow(3, NO_CHANGE))}`

  // "추가" 가 무엇을 뜻하는지 실제 날짜로 못 박는다 (`schemaWording.changeLegend`)
  const side = (date: string) => ({ env: env.env, date })
  const legend = changeLegend(sideNames(side(part.left), side(part.right)))
    .map((l) => `${l.word}: ${l.meaning}`)
    .join(' · ')
  return `${head}\n<p class="legend"${st(S.legend)}>${esc(legend)}</p>\n${table(rows.join(''))}`
}

function details(input: HtmlReportInput): string {
  const out = [`<h2${st(S.h2)}>2. 상세내용</h2>`]
  let n = 0
  const no = (): string => `2-${++n}.`
  for (const env of input.envs) out.push(codeSection(no(), env))
  for (const env of input.envs) out.push(schemaSection(no(), env, env.schema))
  return out.join('\n')
}

/* ---------------- 문서 ---------------- */

export function buildHtmlReport(input: HtmlReportInput): string {
  return [
    '<!DOCTYPE html>',
    `<html lang="ko"${st(S.html)}>`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(TITLE)}</title>`,
    `<style>${PRINT_STYLE}</style>`,
    '</head>',
    `<body${st(S.body)}>`,
    `<h1${st(S.h1)}>${esc(TITLE)}</h1>`,
    `<p class="meta"${st(S.meta)}>기준: ${esc(input.basis)} · 만든 시각: ${esc(input.createdAt)}</p>`,
    summary(input),
    details(input),
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** `YYYYMMDD` → `YYYY-MM-DD` */
export const dayText = (sortKey: string): string =>
  `${sortKey.slice(0, 4)}-${sortKey.slice(4, 6)}-${sortKey.slice(6, 8)}`

/**
 * 내려받을 파일 이름 — `변경보고서_환경별_2026-11-27_2026-12-04.html`.
 * md 보고서(`비교보고서_…`)와 이름이 갈려 한 폴더에 섞여도 어느 것인지 보인다.
 */
export const htmlReportFileName = (range: { from: string; to: string }): string =>
  `변경보고서_환경별_${dayText(range.from)}_${dayText(range.to)}.html`
