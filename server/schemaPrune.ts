import { snapshotSortKey } from '../src/lib/fileTypes.ts'
import { clearSchemaCache, joinPath, listSchemaChanges, schemaFileName, type SchemaPlace } from './schemaService.ts'
import type { SchemaConfig, SnapshotChange } from '../src/types.ts'

/**
 * 변경 없는 스키마 덤프 정리 — **개발 서버에만** 붙는다 (`schemaPruneApi.ts`).
 *
 * 덤프는 매일 뜨므로 아무것도 안 바뀐 날의 파일도 쌓인다. 날짜 목록의 변경 이력은 그런 날을 이미 접어
 * 보여주지만(`changeHistory`), 날짜 직접 목록과 폴더에는 그대로 남는다. 그 파일을 지운다.
 *
 * "변경 없음" 은 변경 이력과 같은 잣대다 — 바로 앞 덤프 대비 추가 · 삭제 · 변경된 테이블이 0
 * (`listSchemaChanges`). 그래서 덤프 맨 위 `#` 설명 줄(날짜가 들어 있다)과 시스템 이름 제약 번호(`SYS_C…`)만
 * 다른 덤프는 지운다. 둘 다 화면이 변경으로 세지 않는 것이다.
 */

/**
 * 지워도 되는 덤프 날짜 — 변경 이력에 줄이 생기지 않는 덤프. 순서는 받은 대로(최신순).
 *
 * 남기는 것:
 * - **최신 하나** — 바뀐 것이 없어도 남긴다. 지우면 덤프가 계속 뜨고 있는지 알 길이 없다
 * - **가장 오래된 것**(`base: null`) · **바뀐 덤프** — 변경 이력의 쌍이 이 날짜들로 만들어진다
 * - **날짜로 읽히지 않는 이름** — 목록 끝으로 밀려 앞뒤가 날짜순이 아니다. 지우지 않는다
 *
 * 같다는 것은 이어진다(A = B, B = C 면 A = C). 그래서 줄줄이 같은 덤프를 한꺼번에 지워도 남는 것은
 * 그 구간의 첫 덤프이고, 지운 덤프는 모두 그것과 내용이 같다.
 *
 * @param changes `listSchemaChanges` 결과 — 최신순
 */
export function redundantDumps(changes: readonly SnapshotChange[]): string[] {
  return changes
    .slice(1)
    .filter((c) => c.base !== null && c.added + c.removed + c.modified === 0)
    .filter((c) => snapshotSortKey(c.id) !== '' && snapshotSortKey(c.base ?? '') !== '')
    .map((c) => c.id)
}

/**
 * 미리보기 — 지워도 되는 덤프 날짜.
 *
 * 읽어 둔 덤프를 버리고 **지금 파일로 다시 센다.** 그사이 누가 같은 날짜를 `--force` 로 다시 올렸으면
 * 캐시의 내용은 이미 옛것이다. 지울 목록을 옛 내용으로 정하면 진짜 변경을 지울 수 있다.
 */
export async function findRedundantDumps(place: SchemaPlace, cfg: SchemaConfig): Promise<string[]> {
  clearSchemaCache()
  return redundantDumps(await listSchemaChanges(place, cfg))
}

/**
 * 지우기 — 사람이 미리보기에서 본 날짜(`confirmed`) 중 **지금도** 지워도 되는 것만 지운다.
 *
 * 미리보기 뒤에 새 덤프가 올라오면 예전 최신도 지울 대상이 되지만, 사람이 본 적 없는 것은 지우지 않는다.
 * 세기는 미리보기가 방금 채운 캐시를 쓴다 — SSH 는 덤프 하나에 접속 하나라, 몇 초 전에 읽은 것을
 * 다시 읽으면 지우기만 그만큼 느려진다. 날짜 목록(`ls`)은 캐시하지 않아 새로 생긴 덤프는 바로 보인다.
 *
 * 지운 뒤(실패해도) 캐시를 비운다 — 날짜 목록 · 변경 이력이 지운 파일을 들고 있으면 안 된다.
 *
 * @returns 실제로 지운 날짜 (최신순)
 */
export async function deleteRedundantDumps(
  place: SchemaPlace,
  cfg: SchemaConfig,
  confirmed: readonly string[]
): Promise<string[]> {
  const wanted = new Set(confirmed)
  const targets = redundantDumps(await listSchemaChanges(place, cfg)).filter((d) => wanted.has(d))
  try {
    await place.source.deleteFiles(
      joinPath(place.root, place.env),
      targets.map((date) => schemaFileName(cfg.fileName, place.env, date))
    )
  } finally {
    clearSchemaCache()
  }
  return targets
}
