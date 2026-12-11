import type { IncomingMessage, ServerResponse } from 'node:http'
import { readSourceConfig, type ApiHandler } from './api.ts'
import { parseUrl, sendError, sendJson } from './http.ts'
import { deleteRedundantDumps, findRedundantDumps } from './schemaPrune.ts'
import type { SchemaPlace } from './schemaService.ts'
import type { RepositoryConfig } from './snapshotRepository.ts'
import { createSource, sourceKey } from './source/resolve.ts'
import { SourceError } from './source/types.ts'
import type { SchemaDuplicatesDeleteResponse, SchemaDuplicatesResponse } from '../src/types.ts'

/**
 * 변경 없는 스키마 덤프 정리 API — 이 도구의 **유일한 쓰기 API**. 개발 · 미리보기 서버(`codeRepositoryPlugin`)와
 * 배포 서버(`main.ts`) 모두 읽기 API 앞에 꽂는다. 지울 수 있는 것은 바로 앞 덤프와 내용이 같은 덤프뿐이다.
 *
 *   GET    /api/v1/schemas/duplicates?env=[&소스 파라미터]                  지워도 되는 덤프 날짜 (미리보기)
 *   DELETE /api/v1/schemas/duplicates?env=&date=…&date=…[&소스 파라미터]    그중 지금도 지워도 되는 것만 지운다
 *
 * 소스 파라미터는 읽기 API 와 같다 (`readSourceConfig`). 지울 날짜는 화면이 보낸 것을 믿지 않고
 * 서버가 다시 세어 겹치는 것만 지운다 (`deleteRedundantDumps`).
 *
 * 다른 사이트가 브라우저를 통해 이 주소를 부르지 못하는 것은 DELETE 라서다 — 교차 출처 DELETE 는
 * 브라우저가 먼저 허락을 묻는데(preflight), 개발 서버는 CORS 를 끄고(`vite.config.ts`) 배포 서버는 CORS 헤더를
 * 내지 않아 막힌다. **인증은 없다** — 사이트를 열 수 있는 사람은 누구나 지울 수 있다.
 */
export function createSchemaPruneHandler(cfg: RepositoryConfig, projectRoot: string): ApiHandler {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const { pathname, query } = parseUrl(req)
    if (pathname !== '/schemas/duplicates' || (req.method !== 'GET' && req.method !== 'DELETE')) {
      next()
      return
    }

    const env = query.get('env') ?? ''
    if (!isSafeEnv(env)) {
      sendError(res, 400, 'INVALID_ENV', `환경 폴더에는 스키마 폴더 아래 상대 경로만 적습니다: ${env}`)
      return
    }
    const config = readSourceConfig(query)
    const root = (config.schemaRoot ?? '').trim()
    if (!root) {
      sendError(res, 400, 'SCHEMA_ROOT_MISSING', '스키마 폴더(schemaRoot)가 설정돼 있지 않습니다.')
      return
    }
    const dates = query.getAll('date').map((d) => d.trim()).filter(Boolean)
    if (req.method === 'DELETE' && dates.length === 0) {
      sendError(res, 400, 'MISSING_PARAM', '지울 날짜(date)가 하나 이상 필요합니다.')
      return
    }

    let place: SchemaPlace
    try {
      place = { source: createSource(config, projectRoot), key: sourceKey(config, projectRoot), root, env }
    } catch (e) {
      const err = e as SourceError
      sendError(res, 400, err.code ?? 'SOURCE_INVALID', err.message)
      return
    }

    void (async () => {
      try {
        if (req.method === 'GET') {
          const body: SchemaDuplicatesResponse = { env, dates: await findRedundantDumps(place, cfg.schema) }
          sendJson(res, 200, body)
          return
        }
        const body: SchemaDuplicatesDeleteResponse = {
          env,
          deleted: await deleteRedundantDumps(place, cfg.schema, dates),
        }
        sendJson(res, 200, body)
      } catch (e) {
        if (e instanceof SourceError) {
          sendError(res, 502, e.code, e.message)
          return
        }
        sendError(res, 500, 'INTERNAL', (e as Error).message)
      }
    })()
  }
}

/** 환경은 스키마 폴더 아래 상대 경로만 — `rel/qa` 처럼 여러 단은 되고, 밖으로 나가는 `..` 는 안 된다 */
export const isSafeEnv = (env: string): boolean =>
  !env.startsWith('/') && !env.includes('\\') && env.split('/').every((seg) => seg !== '..' && seg !== '.')
