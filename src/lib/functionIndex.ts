import type { ComparedFunction, DiffRow, FileStatus } from '../types.ts'
import { extensionOf } from './fileTypes.ts'

/**
 * 파일 본문에서 **함수 정의**를 뽑는다 — 파일 목록 검색이 경로와 함께 함수명도 찾게 하려고.
 *
 * 정의 = 본문이 붙은 것. 미리 적어 두는 선언(원형)은 뺀다.
 *   C (`.pc` `.h` …)        `static int chk_ord_qty(long qty) {`   ← 잡는다
 *                           `static int chk_ord_qty(long qty);`    ← 선언 — 뺀다
 *   PL/SQL (`.pkb` `.sql` …) `FUNCTION get_total(p IN NUMBER) RETURN NUMBER IS`  ← 잡는다
 *                           `FUNCTION get_total(p IN NUMBER) RETURN NUMBER;`     ← 스펙 선언 — 뺀다
 *
 * 컴파일러가 아니라 **문법 모양으로 근사**한다. 주석 · 문자열 · `#` 전처리 줄을 먼저 지우고(줄 수는 그대로)
 * 남은 글자에서 찾으므로 주석 속 코드에는 걸리지 않는다. 특이한 매크로로 감싼 정의는 놓칠 수 있다.
 */

export interface FunctionDef {
  name: string
  /** 함수 이름이 있는 줄 (1-based) */
  line: number
  /** 함수가 끝나는 줄 — C 는 닫는 `}`, PL/SQL 은 다음 정의 바로 앞 (1-based) */
  endLine: number
}

export type Language = 'c' | 'plsql'

const C_EXTENSIONS = new Set(['pc', 'pch', 'h', 'c', 'cc', 'cpp', 'hpp'])
const PLSQL_EXTENSIONS = new Set(['pkb', 'pks', 'pkg', 'sql', 'prc', 'fnc'])

export function languageOf(path: string): Language | null {
  const ext = extensionOf(path)
  if (C_EXTENSIONS.has(ext)) return 'c'
  if (PLSQL_EXTENSIONS.has(ext)) return 'plsql'
  return null
}

/** 정의를 뽑는다. 모르는 확장자면 빈 목록. 같은 이름이 또 나오면(`#ifdef` 갈래 · 오버로드) 처음 것만 */
export function extractFunctions(path: string, text: string): FunctionDef[] {
  const lang = languageOf(path)
  if (!lang || !text) return []
  const defs = lang === 'c' ? findCFunctions(maskC(text)) : findPlsqlFunctions(maskPlsql(text))
  return firstByName(defs, lang)
}

export function nameKey(name: string, lang: Language): string {
  // PL/SQL 은 대소문자를 가리지 않는다
  return lang === 'plsql' ? name.toUpperCase() : name
}

function firstByName(defs: FunctionDef[], lang: Language): FunctionDef[] {
  const seen = new Set<string>()
  return defs.filter((d) => {
    const key = nameKey(d.name, lang)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/* ------------------------------------------------------------------ */
/* 지우기 — 주석 · 문자열을 공백으로 바꾼다. 줄바꿈은 남겨 줄 번호가 그대로다       */
/* ------------------------------------------------------------------ */

function blank(text: string, from: number, to: number): string {
  return text.slice(from, to).replace(/[^\n]/g, ' ')
}

/** `from` 에서 시작하는 줄 끝 (줄바꿈 앞) */
function lineEnd(text: string, from: number): number {
  const nl = text.indexOf('\n', from)
  return nl < 0 ? text.length : nl
}

function blockCommentEnd(text: string, from: number): number {
  const close = text.indexOf('*/', from + 2)
  return close < 0 ? text.length : close + 2
}

/** 따옴표 문자열 끝. `escape` 가 `\\` 면 C, `''` 면 SQL(같은 따옴표 두 번이 이스케이프) */
function quotedEnd(text: string, from: number, quote: string, sqlEscape: boolean): number {
  let i = from + 1
  while (i < text.length) {
    const c = text[i]
    if (!sqlEscape && c === '\\') {
      i += 2
      continue
    }
    if (c === quote && sqlEscape && text[i + 1] === quote) {
      i += 2
      continue
    }
    if (c === quote) return i + 1
    // C 문자열은 줄을 넘지 않는다 — 짝이 안 맞아도 다음 줄까지 지우지 않게
    if (c === '\n' && !sqlEscape) return i
    i++
  }
  return text.length
}

/** `#` 전처리 줄 끝 — 줄 끝 `\` 로 이어진 줄까지 */
function preprocessorEnd(text: string, from: number): number {
  let end = lineEnd(text, from)
  while (end < text.length && text[end - 1] === '\\') end = lineEnd(text, end + 1)
  return end
}

function isLineStart(text: string, i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    if (text[k] === '\n') return true
    if (text[k] !== ' ' && text[k] !== '\t') return false
  }
  return true
}

/** C 에서 `i` 에 지울 구간이 시작되면 그 끝을, 아니면 -1 */
function cMaskedEnd(text: string, i: number): number {
  const c = text[i]
  const next = text[i + 1]
  if (c === '/' && next === '/') return lineEnd(text, i)
  if (c === '/' && next === '*') return blockCommentEnd(text, i)
  if (c === '"' || c === "'") return quotedEnd(text, i, c, false)
  if (c === '#' && isLineStart(text, i)) return preprocessorEnd(text, i)
  return -1
}

function plsqlMaskedEnd(text: string, i: number): number {
  const c = text[i]
  const next = text[i + 1]
  if (c === '-' && next === '-') return lineEnd(text, i)
  if (c === '/' && next === '*') return blockCommentEnd(text, i)
  if (c === "'") return quotedEnd(text, i, c, true)
  return -1
}

function maskWith(text: string, maskedEnd: (text: string, i: number) => number): string {
  let out = ''
  let copied = 0
  let i = 0
  while (i < text.length) {
    const end = maskedEnd(text, i)
    if (end < 0) {
      i++
      continue
    }
    out += text.slice(copied, i) + blank(text, i, end)
    copied = end
    i = Math.max(end, i + 1)
  }
  return out + text.slice(copied)
}

export function maskC(text: string): string {
  return maskWith(text, cMaskedEnd)
}

export function maskPlsql(text: string): string {
  return maskWith(text, plsqlMaskedEnd)
}

/** 주석 · 문자열만 지우고 `#` 전처리 줄은 남긴다 — `#define` 을 읽을 때 (`declarationIndex.ts`) */
export function maskCKeepDirectives(text: string): string {
  return maskWith(text, (t, i) => (t[i] === '#' && isLineStart(t, i) ? -1 : cMaskedEnd(t, i)))
}

/* ------------------------------------------------------------------ */
/* 줄 번호                                                              */
/* ------------------------------------------------------------------ */

export function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1)
  }
  return starts
}

/** 글자 위치 → 줄 번호 (1-based) */
export function lineOf(starts: number[], index: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= index) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/* ------------------------------------------------------------------ */
/* C — 바깥(중괄호 깊이 0)의 `{` 바로 앞이 `이름(…)` 이면 함수 정의다           */
/* ------------------------------------------------------------------ */

/** 이름 자리에 와도 함수가 아닌 것 */
export const C_NOT_FUNCTION = new Set([
  'if', 'for', 'while', 'switch', 'return', 'sizeof', 'do', 'else', 'case',
  '__attribute__', '__declspec', 'defined',
])

const IDENT_CHAR = /[A-Za-z0-9_]/

function prevNonSpace(text: string, from: number): number {
  let i = from
  while (i >= 0 && /\s/.test(text[i])) i--
  return i
}

/** `close` 의 `)` 와 짝인 `(` 위치. 없으면 -1 */
function openParenOf(text: string, close: number): number {
  let depth = 0
  for (let i = close; i >= 0; i--) {
    if (text[i] === ')') depth++
    if (text[i] === '(') depth--
    if (depth === 0) return i
  }
  return -1
}

/** `end` 에서 끝나는 식별자의 시작 위치. 식별자가 아니면 -1 */
function identStart(text: string, end: number): number {
  let i = end
  while (i >= 0 && IDENT_CHAR.test(text[i])) i--
  const start = i + 1
  if (start > end || /[0-9]/.test(text[start])) return -1
  return start
}

/**
 * K&R 형식 — `int f(a, b) int a; char *b; {` — 에서 인자 선언 앞의 `)` 를 찾는다.
 * `)` 와 `{` 사이가 `int a;` 같은 선언뿐일 때만 인정한다. 아니면 -1.
 */
function knrCloseParen(text: string, semicolon: number): number {
  let i = semicolon
  while (i >= 0 && /[\w\s*,[\];]/.test(text[i])) i--
  if (i < 0 || text[i] !== ')') return -1
  const between = text.slice(i + 1, semicolon + 1).trimStart()
  return /^[A-Za-z_]/.test(between) ? i : -1
}

/** 깊이 0 의 `{` 가 함수 본문을 여는 것이면 그 이름과 이름 위치 */
export function cHeaderBefore(text: string, brace: number): { name: string; index: number } | null {
  let close = prevNonSpace(text, brace - 1)
  if (text[close] === ';') close = knrCloseParen(text, close)
  if (close < 0 || text[close] !== ')') return null

  const open = openParenOf(text, close)
  if (open < 0) return null
  const nameEnd = prevNonSpace(text, open - 1)
  const start = identStart(text, nameEnd)
  if (start < 0) return null

  const name = text.slice(start, nameEnd + 1)
  if (C_NOT_FUNCTION.has(name)) return null
  return { name, index: start }
}

function findCFunctions(masked: string): FunctionDef[] {
  const starts = lineStarts(masked)
  const defs: FunctionDef[] = []
  let depth = 0
  let current: { name: string; line: number } | null = null

  for (let i = 0; i < masked.length; i++) {
    const c = masked[i]
    if (c === '{') {
      const header = depth === 0 ? cHeaderBefore(masked, i) : null
      if (header) current = { name: header.name, line: lineOf(starts, header.index) }
      depth++
      continue
    }
    if (c !== '}') continue
    depth = Math.max(0, depth - 1)
    if (depth > 0 || !current) continue
    defs.push({ ...current, endLine: lineOf(starts, i) })
    current = null
  }
  return defs
}

/* ------------------------------------------------------------------ */
/* PL/SQL — `FUNCTION|PROCEDURE 이름` 뒤에 `;` 보다 `IS|AS` 가 먼저 오면 정의다   */
/* ------------------------------------------------------------------ */

const PLSQL_NAME = String.raw`(?:"[^"\n]+"|[A-Za-z_][\w$#]*)`
export const PLSQL_HEADER = new RegExp(
  String.raw`\b(?:FUNCTION|PROCEDURE)\s+(${PLSQL_NAME}(?:\s*\.\s*${PLSQL_NAME})?)`,
  'gi'
)

/** 이름 뒤에서 `IS` / `AS` 를 만나면 true, `;` 나 바깥 `)` 를 먼저 만나면 false */
export function plsqlIsDefinition(text: string, from: number): boolean {
  let depth = 0
  let i = from
  while (i < text.length) {
    const c = text[i]
    if (c === '(') depth++
    if (c === ')') depth--
    // 바깥 괄호가 닫히면 `TYPE … AS OBJECT ( MEMBER FUNCTION f RETURN NUMBER )` 같은 선언이다
    if (depth < 0 || (depth === 0 && c === ';')) return false
    const word = depth === 0 && !IDENT_CHAR.test(text[i - 1] ?? '') ? /^[A-Za-z_]\w*/.exec(text.slice(i, i + 40)) : null
    if (!word) {
      i++
      continue
    }
    const upper = word[0].toUpperCase()
    if (upper === 'IS' || upper === 'AS') return true
    i += word[0].length
  }
  return false
}

function findPlsqlFunctions(masked: string): FunctionDef[] {
  const starts = lineStarts(masked)
  const found: { name: string; line: number }[] = []
  for (const m of masked.matchAll(PLSQL_HEADER)) {
    const after = (m.index ?? 0) + m[0].length
    if (!plsqlIsDefinition(masked, after)) continue
    const name = m[1].replace(/\s+/g, '').replace(/"/g, '')
    found.push({ name, line: lineOf(starts, after - m[1].length) })
  }
  const lastLine = starts.length
  return found.map((f, k) => ({ ...f, endLine: (found[k + 1]?.line ?? lastLine + 1) - 1 }))
}

/* ------------------------------------------------------------------ */
/* 좌우 합치기                                                          */
/* ------------------------------------------------------------------ */

function changedLines(rows: readonly DiffRow[]): { a: Set<number>; b: Set<number> } {
  const a = new Set<number>()
  const b = new Set<number>()
  for (const r of rows) {
    if ((r.kind === 'modify' || r.kind === 'remove') && r.aNo !== null) a.add(r.aNo)
    if ((r.kind === 'modify' || r.kind === 'add') && r.bNo !== null) b.add(r.bNo)
  }
  return { a, b }
}

function touches(def: FunctionDef, changed: Set<number>): boolean {
  for (let line = def.line; line <= def.endLine; line++) {
    if (changed.has(line)) return true
  }
  return false
}

/**
 * 좌우 정의를 이름으로 짝지어 판정을 붙인다. 순서는 파일 안 위치(오른쪽 기준, 없으면 왼쪽).
 *
 * @param rows 같은 무시 옵션으로 만든 diff 행 — 파일 판정과 함수 판정이 어긋나지 않게 같은 것을 쓴다.
 *             파일이 너무 커서 diff 를 건너뛰었으면 비어 있고, 그때 양쪽에 있는 함수는 동일로 본다.
 */
export function compareFunctions(
  path: string,
  leftText: string | null,
  rightText: string | null,
  rows: readonly DiffRow[]
): ComparedFunction[] {
  const lang = languageOf(path)
  if (!lang) return []
  const leftDefs = leftText ? extractFunctions(path, leftText) : []
  // 내용이 같은 파일은 한 번만 뽑는다 — 대부분의 파일이 동일하다
  const rightDefs = rightText === leftText ? leftDefs : extractFunctions(path, rightText ?? '')

  const pairs = new Map<string, { left?: FunctionDef; right?: FunctionDef }>()
  for (const d of leftDefs) pairs.set(nameKey(d.name, lang), { left: d })
  for (const d of rightDefs) {
    const key = nameKey(d.name, lang)
    pairs.set(key, { ...pairs.get(key), right: d })
  }

  const changed = changedLines(rows)
  const status = (left?: FunctionDef, right?: FunctionDef): FileStatus => {
    if (!left) return 'added'
    if (!right) return 'removed'
    return touches(left, changed.a) || touches(right, changed.b) ? 'modified' : 'same'
  }

  return [...pairs.values()]
    .map(({ left, right }) => ({
      name: (right ?? left)!.name,
      status: status(left, right),
      leftLine: left?.line ?? null,
      rightLine: right?.line ?? null,
    }))
    .sort((x, y) => (x.rightLine ?? x.leftLine ?? 0) - (y.rightLine ?? y.leftLine ?? 0))
}
