import type { ComparedDeclaration, DeclarationKind, FileStatus } from '../types.ts'
import {
  C_NOT_FUNCTION,
  PLSQL_HEADER,
  cHeaderBefore,
  extractFunctions,
  languageOf,
  lineOf,
  lineStarts,
  maskC,
  maskCKeepDirectives,
  maskPlsql,
  nameKey,
  plsqlIsDefinition,
  type Language,
} from './functionIndex.ts'

/**
 * 함수 정의 **밖**의 이름 있는 것을 뽑는다 — 보고서가 "헤더에서 무엇이 바뀌었나" 를 말하게 하려고.
 *
 * 함수 목록(`functionIndex.ts`)은 본문이 붙은 정의만 잡는다. 그래서 헤더(`.h`)나 PL/SQL 스펙(`.pks`)은
 * 바뀌어도 `변경` 이라는 말밖에 할 수 없었다. 여기서 잡는 것:
 *
 *   매크로     `#define ERR_ISIN_LMT -28`            (인클루드 가드 `#ifndef X` / `#define X` 는 뺀다)
 *   함수 선언  `int ord_create(ORD_REQ *req);`         (같은 파일에 정의가 있는 함수는 뺀다 — 함수 목록이 말한다)
 *              `FUNCTION get_total(p NUMBER) RETURN NUMBER;`   (PL/SQL 스펙)
 *   타입       `typedef struct { … } ORD_REQ;` · `struct ord { … };`
 *
 * `functionIndex.ts` 와 같이 문법 모양으로 근사한다. 주석 · 문자열 속 모양에는 걸리지 않는다.
 * 전역 변수(`extern int g_cnt;`)와 Pro*C `EXEC SQL …;` 은 잡지 않는다.
 */

export interface DeclarationDef {
  kind: DeclarationKind
  name: string
  /** 선언이 시작되는 줄 (1-based) */
  line: number
  /** 선언이 끝나는 줄 — `;` 또는 매크로의 마지막 이어진 줄 (1-based) */
  endLine: number
  /** 견줄 본문 — 주석을 지우고 공백을 하나로 줄인 선언 전체 */
  body: string
}

/** 주석 · 줄바꿈 · 공백 차이는 본문 차이가 아니다 */
const flatten = (text: string): string => text.trim().replace(/\s+/g, ' ')

const IDENT = String.raw`[A-Za-z_]\w*`

/* ------------------------------------------------------------------ */
/* C — 매크로                                                            */
/* ------------------------------------------------------------------ */

/** `end` 바로 앞(줄 끝 공백 · `\r` 은 건너뛰고)이 `\` 인가 — 다음 줄로 이어지는 매크로 */
function continues(text: string, end: number): boolean {
  let i = end - 1
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i--
  return text[i] === '\\'
}

/** 줄 끝 `\` 로 이어진 매크로의 끝 위치 */
function macroEnd(text: string, from: number): number {
  let end = from
  while (end < text.length && continues(text, end)) {
    const nl = text.indexOf('\n', end + 1)
    end = nl < 0 ? text.length : nl
  }
  return end
}

function cMacros(text: string): DeclarationDef[] {
  const masked = maskCKeepDirectives(text)
  const starts = lineStarts(masked)
  const guards = new Set(
    [...masked.matchAll(new RegExp(String.raw`^[ \t]*#[ \t]*ifndef[ \t]+(${IDENT})`, 'gm'))].map((m) => m[1])
  )
  const out: DeclarationDef[] = []
  for (const m of masked.matchAll(new RegExp(String.raw`^[ \t]*#[ \t]*define[ \t]+(${IDENT})([^\n]*)`, 'gm'))) {
    const [whole, name, body] = m
    if (guards.has(name) && body.trim() === '') continue
    const at = m.index ?? 0
    const end = macroEnd(masked, at + whole.length)
    out.push({
      kind: 'macro',
      name,
      line: lineOf(starts, at),
      endLine: lineOf(starts, end),
      body: flatten(masked.slice(at, end).replace(/\\\s*\n/g, ' ')),
    })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* C — 바깥(중괄호 깊이 0)의 `;` 로 끝나는 문장: 타입 · 함수 선언               */
/* ------------------------------------------------------------------ */

/** `typedef … NAME;` 의 NAME — 함수 포인터(`(*CB)(…)`)면 괄호 안, 구조체면 닫는 `}` 뒤 첫 이름 */
function typedefName(flat: string): string | null {
  const pointer = new RegExp(String.raw`\(\s*\*\s*(${IDENT})\s*\)\s*\(`).exec(flat)
  if (pointer) return pointer[1]
  const close = flat.lastIndexOf('}')
  if (close >= 0) return new RegExp(IDENT).exec(flat.slice(close + 1))?.[0] ?? null
  return new RegExp(String.raw`(${IDENT})\s*(?:\[[^\]]*\]\s*)*$`).exec(flat)?.[1] ?? null
}

/** `int f(…)` 처럼 반환형 뒤 `이름(…)` 으로 끝나는 문장이면 그 이름 */
function prototypeName(flat: string): string | null {
  if (flat.includes('{') || flat.includes('=')) return null
  const m = new RegExp(String.raw`(${IDENT})\s*\((?:[^()]|\([^()]*\))*\)$`).exec(flat)
  if (!m || C_NOT_FUNCTION.has(m[1])) return null
  // 앞에 반환형이 있어야 선언이다 — `foo(1);` 같은 호출 모양은 바깥에 올 일이 없지만 걸러 둔다
  const before = flat.slice(0, m.index).trim()
  return /[\w*]$/.test(before) ? m[1] : null
}

function cStatement(flat: string): { kind: DeclarationKind; name: string } | null {
  if (/^EXEC\b/i.test(flat)) return null
  if (/^typedef\b/.test(flat)) {
    const name = typedefName(flat)
    return name ? { kind: 'type', name } : null
  }
  const tag = new RegExp(String.raw`^(?:(?:static|extern|const|volatile)\s+)*(?:struct|union|enum)\s+(${IDENT})\s*\{`).exec(flat)
  if (tag) return { kind: 'type', name: tag[1] }
  const proto = prototypeName(flat)
  return proto ? { kind: 'prototype', name: proto } : null
}

function cStatements(masked: string): DeclarationDef[] {
  const starts = lineStarts(masked)
  const out: DeclarationDef[] = []
  let depth = 0
  let inFunction = false
  let from = 0

  const take = (to: number): void => {
    const text = masked.slice(from, to)
    const lead = text.search(/\S/)
    const body = flatten(text)
    const found = lead < 0 ? null : cStatement(body)
    if (found) out.push({ ...found, line: lineOf(starts, from + lead), endLine: lineOf(starts, to), body })
  }

  for (let i = 0; i < masked.length; i++) {
    const c = masked[i]
    if (c === '{') {
      if (depth === 0 && cHeaderBefore(masked, i)) inFunction = true
      depth++
    } else if (c === '}') {
      depth = Math.max(0, depth - 1)
      // 함수 본문은 `;` 없이 끝난다 — 다음 문장은 여기서 시작한다
      if (depth === 0 && inFunction) {
        inFunction = false
        from = i + 1
      }
    } else if (c === ';' && depth === 0) {
      take(i)
      from = i + 1
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* PL/SQL — `FUNCTION|PROCEDURE 이름 … ;` (본문 없는 선언)                   */
/* ------------------------------------------------------------------ */

/** 이름 뒤 바깥 `;` 위치. 바깥 `)` 를 먼저 만나면(객체 타입의 멤버) -1 */
function plsqlDeclarationEnd(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++
    if (text[i] === ')') depth--
    if (depth < 0) return -1
    if (depth === 0 && text[i] === ';') return i
  }
  return -1
}

function plsqlDeclarations(masked: string): DeclarationDef[] {
  const starts = lineStarts(masked)
  const out: DeclarationDef[] = []
  for (const m of masked.matchAll(PLSQL_HEADER)) {
    const after = (m.index ?? 0) + m[0].length
    if (plsqlIsDefinition(masked, after)) continue
    const end = plsqlDeclarationEnd(masked, after)
    if (end < 0) continue
    const name = m[1].replace(/\s+/g, '').replace(/"/g, '')
    const at = m.index ?? 0
    // PL/SQL 은 대소문자를 가리지 않는다
    const body = flatten(masked.slice(at, end)).toUpperCase()
    out.push({ kind: 'prototype', name, line: lineOf(starts, at), endLine: lineOf(starts, end), body })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 뽑기 · 좌우 합치기                                                     */
/* ------------------------------------------------------------------ */

const keyOf = (d: { kind: DeclarationKind; name: string }, lang: Language): string => `${d.kind}:${nameKey(d.name, lang)}`

/** 선언을 뽑는다. 모르는 확장자면 빈 목록. 같은 종류 · 이름이 또 나오면(`#ifdef` 갈래) 처음 것만 */
export function extractDeclarations(path: string, text: string): DeclarationDef[] {
  const lang = languageOf(path)
  if (!lang || !text) return []
  const found = lang === 'c' ? [...cMacros(text), ...cStatements(maskC(text))] : plsqlDeclarations(maskPlsql(text))
  // 정의가 있는 함수의 선언은 함수 목록이 이미 말한다 — 둘 다 적으면 같은 변경이 두 번 나온다
  const defined = new Set(extractFunctions(path, text).map((d) => nameKey(d.name, lang)))
  const seen = new Set<string>()
  return found
    .filter((d) => d.kind !== 'prototype' || !defined.has(nameKey(d.name, lang)))
    .filter((d) => {
      const key = keyOf(d, lang)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.line - b.line)
}

/**
 * 좌우 선언을 종류 · 이름으로 짝지어 **바뀐 것만** 돌려준다. 순서는 파일 안 위치(오른쪽 기준, 없으면 왼쪽).
 *
 * 변경은 **선언 본문끼리** 견준다(주석 · 공백 차이는 뺀다). diff 행의 위치로 가리면 안 된다 —
 * 헤더는 `typedef struct {` · 빈 줄처럼 같은 줄이 되풀이돼, 그 사이에 새 구조체를 끼우면 diff 가
 * 추가 줄을 옆 구조체 쪽으로 밀어 붙여 손대지 않은 구조체까지 변경으로 잡혔다.
 */
export function compareDeclarations(
  path: string,
  leftText: string | null,
  rightText: string | null
): ComparedDeclaration[] {
  const lang = languageOf(path)
  // 내용이 같은 파일에는 바뀐 선언이 있을 수 없다 — 대부분의 파일이 동일하다
  if (!lang || leftText === rightText) return []

  const pairs = new Map<string, { left?: DeclarationDef; right?: DeclarationDef }>()
  for (const d of leftText ? extractDeclarations(path, leftText) : []) pairs.set(keyOf(d, lang), { left: d })
  for (const d of rightText ? extractDeclarations(path, rightText) : []) {
    const key = keyOf(d, lang)
    pairs.set(key, { ...pairs.get(key), right: d })
  }

  const status = (left?: DeclarationDef, right?: DeclarationDef): FileStatus => {
    if (!left) return 'added'
    if (!right) return 'removed'
    return left.body === right.body ? 'same' : 'modified'
  }

  const out: (ComparedDeclaration & { at: number })[] = []
  for (const { left, right } of pairs.values()) {
    const s = status(left, right)
    const def = (right ?? left)!
    if (s !== 'same') out.push({ kind: def.kind, name: def.name, status: s, at: def.line })
  }
  return out.sort((x, y) => x.at - y.at).map(({ at: _at, ...d }) => d)
}
