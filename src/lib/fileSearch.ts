import type { ComparedFile, ComparedFunction } from '../types.ts'

/**
 * 파일 목록 검색 — **경로 또는 함수명**이 검색어를 품고 있으면 맞은 것이다 (대소문자 무시).
 *
 * 돌려주는 값
 *   null   안 맞음 — 목록에서 뺀다
 *   []     경로가 맞음 — 함수명은 달지 않는다. 짧은 검색어마다 함수가 줄줄이 붙으면 목록이 지저분해진다
 *   [f…]   경로는 안 맞고 함수명이 맞음 — 왜 걸렸는지 파일 행 아래에 보여 줄 함수들
 *
 * @param query 앞뒤 공백을 뺀 검색어. 비어 있으면 늘 맞는다
 */
export function matchFile(
  file: Pick<ComparedFile, 'path' | 'functions'>,
  query: string
): ComparedFunction[] | null {
  const q = query.trim().toLowerCase()
  if (!q || file.path.toLowerCase().includes(q)) return []
  const hits = file.functions.filter((fn) => fn.name.toLowerCase().includes(q))
  return hits.length > 0 ? hits : null
}

/** 함수로 이동할 때 볼 쪽과 줄 — 오른쪽(이후)에 있으면 오른쪽, 지워진 함수면 왼쪽 */
export function functionTarget(fn: ComparedFunction): { side: 'a' | 'b'; line: number } | null {
  if (fn.rightLine !== null) return { side: 'b', line: fn.rightLine }
  if (fn.leftLine !== null) return { side: 'a', line: fn.leftLine }
  return null
}
