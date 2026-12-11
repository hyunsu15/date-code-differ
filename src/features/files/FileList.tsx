import { useState } from 'react'
import { pct, simColor, splitPath } from '../../lib/format.ts'
import { STATUS_LABEL, type ComparedFile, type ComparedFunction } from '../../types.ts'
import SameFold from './SameFold.tsx'

/** 한 파일에서 처음에 보여 줄 함수 수 — 넘으면 `+N개` 로 접는다 */
const FUNCTION_PREVIEW = 3

interface FileListProps {
  /** 바뀐 파일 — 늘 보인다 */
  files: ComparedFile[]
  /** 동일한 파일 — 맨 아래 접힘 줄 밑. 펼쳤거나 검색 중일 때만 보인다 */
  same: ComparedFile[]
  sameOpen: boolean
  /** 검색 중 — 동일한 것도 접기와 상관없이 맞는 것을 보여준다 */
  searching: boolean
  onToggleSame: () => void
  selectedPath: string | null
  onSelect: (path: string) => void
  /** 함수명으로만 검색에 걸린 파일 → 걸린 함수들 (`lib/fileSearch.ts`). 경로로 걸린 파일은 없다 */
  functionHits: ReadonlyMap<string, ComparedFunction[]>
  /** 함수명에서 검색어를 굵게 칠하려고 받는다 */
  query: string
  /** 함수를 누르면 그 파일을 열고 함수가 시작되는 줄로 간다 */
  onSelectFunction: (path: string, fn: ComparedFunction) => void
  /**
   * **내 제외 목록**에 넣거나 뺀다 (`features/settings/localExclude.ts`).
   * 팀이 함께 쓰는 규칙 파일은 여기서 건드리지 않는다.
   */
  onToggleExclude: (path: string) => void
  /** 목록이 비었을 때 보여줄 안내 */
  emptyMessage: string
}

/**
 * 좌우 비교 결과 파일 목록.
 * 유사도 막대는 양쪽에 모두 있는 파일에만 뜬다 (신규/삭제는 비교 대상이 없다).
 *
 * 제외 목록에 걸린 파일은 **지우지 않고 흐리게** 둔다 (펼쳤을 때). 같은 자리에 그대로
 * 있어야 "왜 이게 안 보이지" 가 풀리고, 어떤 규칙에 걸렸는지도 함께 보여 준다 —
 * 규칙을 고칠 곳을 바로 알 수 있어야 접기가 무섭지 않다.
 *
 * 항목마다 **접기 버튼**이 있다. 지금 보고 있는 변경과 상관없는 파일 두어 개를 치우는
 * 데 팀 규칙 파일을 고칠 수는 없어서, 그 자리에서 바로 접을 수 있어야 한다.
 */
export default function FileList({
  files,
  same,
  sameOpen,
  searching,
  onToggleSame,
  selectedPath,
  onSelect,
  functionHits,
  query,
  onSelectFunction,
  onToggleExclude,
  emptyMessage,
}: FileListProps) {
  /** `+N개` 를 눌러 함수를 다 펼친 파일 */
  const [allFunctions, setAllFunctions] = useState<ReadonlySet<string>>(() => new Set())
  const showAllFunctions = (path: string): void => setAllFunctions((prev) => new Set(prev).add(path))

  if (files.length === 0 && same.length === 0) {
    return (
      <div className="filelist">
        <div className="filelist-empty">{emptyMessage}</div>
      </div>
    )
  }

  const item = (f: ComparedFile) => {
        const { dir, name } = splitPath(f.path)
        // 한쪽에만 있는 파일은 비교 대상이 없으므로 유사도 막대 대신 안내를 보여준다
        const oneSided = f.status === 'added' || f.status === 'removed'
        // 규칙 파일 때문에 접힌 것은 여기서 펼 수 없다 — 고칠 자리가 다르다
        const byFile = f.excluded && !f.excludedLocal

        return (
          <div
            key={f.path}
            className={[
              'file-item',
              f.path === selectedPath ? 'active' : '',
              f.excluded ? 'excluded' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <div className="file-main">
              <button
                type="button"
                className="file-open"
                onClick={() => onSelect(f.path)}
                title={f.excluded ? `${f.path}\n제외 규칙: ${f.excludedBy}` : f.path}
              >
                <div className="row1">
                  <span className="fname">{name}</span>
                  <span className={`badge s-${f.status}`}>{STATUS_LABEL[f.status]}</span>
                  {f.excluded && (
                    <span className="badge s-excluded">{f.excludedLocal ? '내 제외' : '제외'}</span>
                  )}
                </div>

                {dir && <div className="fdir">{dir}</div>}

                {f.excluded && (
                  <div className="excl-why">
                    {f.excludedLocal ? '내 목록' : '규칙'} · {f.excludedBy}
                  </div>
                )}

                <div className="row2">
                  {oneSided ? (
                    <span className="no-sim">
                      {/* 추가·삭제는 배지가 이미 말한다 — 여기는 크기만. "이후 스냅샷에만" 은
                          환경 간 비교(운영 → 테스트)에서는 이전·이후가 아니라 틀린 말이었다 */}
                      파일 전체 · {f.status === 'added' ? f.stats.added : f.stats.removed}줄
                    </span>
                  ) : (
                    <>
                      <span className="simbar">
                        <i
                          style={{
                            width: `${f.stats.lineSimilarity * 100}%`,
                            background: simColor(f.stats.lineSimilarity),
                          }}
                        />
                      </span>
                      <span className="simpct" style={{ color: simColor(f.stats.lineSimilarity) }}>
                        {pct(f.stats.lineSimilarity, 0)}
                      </span>
                      {f.stats.added > 0 && <span className="add">+{f.stats.added}</span>}
                      {f.stats.removed > 0 && <span className="del">−{f.stats.removed}</span>}
                      {f.stats.modified > 0 && <span className="mod">~{f.stats.modified}</span>}
                    </>
                  )}
                </div>
              </button>

              <FunctionHits
                hits={functionHits.get(f.path)}
                query={query}
                all={allFunctions.has(f.path)}
                onShowAll={() => showAllFunctions(f.path)}
                onSelect={(fn) => onSelectFunction(f.path, fn)}
              />
            </div>

            <button
              type="button"
              className="file-excl"
              onClick={() => onToggleExclude(f.path)}
              disabled={byFile}
              title={
                byFile
                  ? `규칙 파일에 적혀 접힌 파일입니다 (${f.excludedBy}).\n` +
                    '펼치려면 ⚙ 설정 → 제외 규칙 의 팀 제외 목록 파일을 고치세요.'
                  : f.excludedLocal
                    ? `내 제외 목록에서 뺍니다 (규칙: ${f.excludedBy})`
                    : '내 제외 목록에 넣어 접습니다 (이 브라우저에만 남습니다)'
              }
              aria-label={f.excludedLocal ? '내 제외 목록에서 빼기' : '내 제외 목록에 넣기'}
            >
              {f.excludedLocal ? '↩' : '⊘'}
            </button>
          </div>
        )
  }

  return (
    <div className="filelist">
      {/* 바뀐 것이 없어도 동일한 것을 펼쳐 볼 수 있게, 접힘 줄은 그대로 둔다 */}
      {files.length === 0 && (
        <div className="filelist-empty slim">
          {searching ? '바뀐 파일 중에는 맞는 것이 없습니다' : '바뀐 파일이 없습니다'}
        </div>
      )}
      {files.map(item)}
      <SameFold count={same.length} open={sameOpen} searching={searching} noun="파일" onToggle={onToggleSame} />
      {(sameOpen || searching) && same.map(item)}
    </div>
  )
}

/** 검색어가 든 부분을 굵게 — 왜 걸렸는지 한눈에 */
function Highlighted({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase()
  const at = q ? text.toLowerCase().indexOf(q) : -1
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  )
}

interface FunctionHitsProps {
  hits: ComparedFunction[] | undefined
  query: string
  /** 접지 않고 다 보여 줄지 */
  all: boolean
  onShowAll: () => void
  onSelect: (fn: ComparedFunction) => void
}

/**
 * 함수명으로 검색에 걸린 파일의 **걸린 함수들** — 파일 행 바로 아래.
 * 누르면 그 함수가 시작되는 줄로 간다. 판정이 동일이 아니면 배지를 단다 (파일 배지와 같은 말).
 */
function FunctionHits({ hits, query, all, onShowAll, onSelect }: FunctionHitsProps) {
  if (!hits || hits.length === 0) return null
  const shown = all ? hits : hits.slice(0, FUNCTION_PREVIEW)
  const rest = hits.length - shown.length

  return (
    <ul className="fn-hits" aria-label="검색에 걸린 함수">
      {shown.map((fn) => {
        const line = fn.rightLine ?? fn.leftLine
        return (
          <li key={fn.name}>
            <button
              type="button"
              className="fn-hit"
              onClick={() => onSelect(fn)}
              title={`${fn.name} — ${fn.rightLine === null ? '왼쪽 ' : ''}${line}번째 줄로 이동`}
            >
              <span className="fn-mark" aria-hidden="true">ƒ</span>
              <span className="fn-name">
                <Highlighted text={fn.name} query={query} />
              </span>
              {fn.status !== 'same' && (
                <span className={`badge s-${fn.status}`}>{STATUS_LABEL[fn.status]}</span>
              )}
            </button>
          </li>
        )
      })}
      {rest > 0 && (
        <li>
          <button type="button" className="fn-more" onClick={onShowAll}>
            +{rest}개 더 보기
          </button>
        </li>
      )}
    </ul>
  )
}
