import { useCallback, useEffect, useState } from 'react'
import { deleteSchemaDuplicates, fetchSchemaDuplicates } from '../../api/client.ts'
import { num } from '../../lib/format.ts'
import { pushToast } from '../../lib/toast.ts'
import type { SourceConfig } from '../../types.ts'

/** 정리할 환경 하나 — 경로(서버에 보낼 것)와 이름(화면에 적을 것) */
export interface PruneEnv {
  path: string
  label: string
}

interface SchemaPruneProps {
  /** 환경 폴더를 붙이지 않은 프리셋 루트 (`SchemaPane` 과 같다) */
  source: SourceConfig
  /** 지금 견주고 있는 환경들 — 같은 환경끼리면 하나 */
  envs: readonly PruneEnv[]
  /** 지운 뒤 — 날짜 목록을 다시 읽게 한다 */
  onPruned: () => void
}

/** 환경마다 지울 날짜 (최신순) */
type Found = { env: PruneEnv; dates: string[] }[]

type Stage =
  | { kind: 'closed' }
  | { kind: 'finding' }
  | { kind: 'found'; found: Found }
  | { kind: 'deleting'; found: Found }
  | { kind: 'failed'; message: string }

const total = (found: Found): number => found.reduce((sum, f) => sum + f.dates.length, 0)

/**
 * **변경 없는 덤프 정리** — 개발 서버(`npm run dev`)에서만 보인다(부르는 쪽이 `import.meta.env.DEV` 로 가린다).
 *
 * 누르면 바로 지우지 않는다. 먼저 지울 날짜를 환경별로 보여주고, 확인을 한 번 더 받는다 — 지운 파일은
 * 되돌릴 수 없다. 지울 것은 서버가 세고(바로 앞 덤프와 테이블이 같은 덤프, 최신은 남김), 지울 때도
 * 서버가 다시 세어 여기서 본 것 중 지금도 지워도 되는 것만 지운다.
 */
export default function SchemaPrune({ source, envs, onPruned }: SchemaPruneProps) {
  const [stage, setStage] = useState<Stage>({ kind: 'closed' })
  const busy = stage.kind === 'finding' || stage.kind === 'deleting'

  const close = useCallback(() => {
    if (!busy) setStage({ kind: 'closed' })
  }, [busy])

  useEffect(() => {
    if (stage.kind === 'closed') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [stage.kind, close])

  const find = async (): Promise<void> => {
    setStage({ kind: 'finding' })
    try {
      const found = await Promise.all(
        envs.map(async (env) => ({ env, dates: (await fetchSchemaDuplicates(source, env.path)).dates }))
      )
      setStage({ kind: 'found', found })
    } catch (e) {
      setStage({ kind: 'failed', message: (e as Error).message })
    }
  }

  const remove = async (found: Found): Promise<void> => {
    setStage({ kind: 'deleting', found })
    let deleted = 0
    try {
      for (const f of found) {
        if (f.dates.length === 0) continue
        deleted += (await deleteSchemaDuplicates(source, f.env.path, f.dates)).deleted.length
      }
    } catch (e) {
      // 앞 환경에서 이미 지운 것이 있을 수 있다 — 목록은 다시 읽어야 맞는다
      if (deleted > 0) onPruned()
      setStage({ kind: 'failed', message: (e as Error).message })
      return
    }
    setStage({ kind: 'closed' })
    onPruned()
    const shown = total(found)
    if (deleted === shown) {
      pushToast('info', `변경 없는 덤프 ${num(deleted)}개를 지웠습니다`)
      return
    }
    pushToast(
      'warn',
      `덤프 ${num(shown)}개 중 ${num(deleted)}개를 지웠습니다`,
      '확인하는 사이 덤프가 새로 올라왔거나 바뀌어, 지금은 지우면 안 되는 것은 남겼습니다.'
    )
  }

  return (
    <>
      <button
        type="button"
        className="btn sm prune-open"
        onClick={() => void find()}
        title={
          '바로 앞 덤프와 테이블이 같은 스키마 덤프 파일을 지웁니다 (개발 서버에서만 보입니다).\n' +
          '누르면 지울 목록을 먼저 보여줍니다.'
        }
      >
        변경 없는 덤프 정리
      </button>

      {stage.kind !== 'closed' && (
        <div className="modal-backdrop" onMouseDown={close}>
          <div
            className="settings prune"
            role="dialog"
            aria-modal="true"
            aria-label="변경 없는 덤프 정리"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <header>
              <b>변경 없는 덤프 정리</b>
              <button type="button" className="btn sm" onClick={close} disabled={busy} aria-label="닫기">
                ✕
              </button>
            </header>

            <div className="settings-body">
              <PruneBody stage={stage} />
            </div>

            <footer>
              <div className="spacer" />
              <button type="button" className="btn sm" onClick={close} disabled={busy}>
                {stage.kind === 'found' && total(stage.found) > 0 ? '취소' : '닫기'}
              </button>
              {(stage.kind === 'found' || stage.kind === 'deleting') && total(stage.found) > 0 && (
                <button
                  type="button"
                  className="btn sm danger"
                  onClick={() => stage.kind === 'found' && void remove(stage.found)}
                  disabled={busy}
                >
                  {stage.kind === 'deleting' ? '지우는 중…' : `${num(total(stage.found))}개 지우기`}
                </button>
              )}
            </footer>
          </div>
        </div>
      )}
    </>
  )
}

/** 창 본문 — 단계마다 보여줄 것 */
function PruneBody({ stage }: { stage: Stage }) {
  if (stage.kind === 'finding') return <p className="settings-note">변경 없는 덤프를 찾는 중… (덤프를 하나씩 읽습니다)</p>
  if (stage.kind === 'failed') return <p className="settings-note prune-error">{stage.message}</p>
  if (stage.kind === 'closed') return null

  if (total(stage.found) === 0) {
    return <p className="settings-note">지울 덤프가 없습니다. 모든 덤프가 바로 앞 덤프와 다르거나 최신입니다.</p>
  }

  return (
    <>
      <p className="settings-note">
        바로 앞 덤프와 테이블 · 컬럼 · 제약 · 인덱스가 모두 같은 덤프입니다. 날짜 목록의 변경 이력에는
        줄이 없는 날입니다. <b>최신 덤프와 변경이 생긴 날의 덤프는 남깁니다.</b>
        <br />
        지운 파일은 되돌릴 수 없습니다. 맨 위 <code>#</code> 설명 줄 · 시스템 이름 제약 번호(SYS_C…)만 다른
        덤프도 지웁니다.
      </p>
      {stage.found.map((f) => (
        <section key={f.env.path} className="prune-env">
          <h4 className="settings-section">
            {f.env.label} <span className="prune-count">{num(f.dates.length)}개</span>
          </h4>
          {f.dates.length === 0 ? (
            <p className="settings-note">지울 덤프가 없습니다.</p>
          ) : (
            <ul className="prune-dates">
              {f.dates.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  )
}
