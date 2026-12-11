import { fetchComparison, fetchSchemaSnapshots, fetchSnapshots } from '../../api/client.ts'
import { snapshotSortKey } from '../../lib/fileTypes.ts'
import { withEnv } from '../settings/envFolder.ts'
import { applyLocalExclude } from '../settings/localExclude.ts'
import { lastWeekRange, lastWeekSelection, type DateIntent, type WeekRange } from '../snapshots/selection.ts'
import { dayText, type EnvPart, type EnvReport, type EnvSchemaPart } from './htmlReport.ts'
import { loadSchemaForReport } from './schemaForReport.ts'
import type { ComparedFile, DiffOptions, EnvFolder, SourceConfig } from '../../types.ts'

/**
 * 환경별 보고서(`htmlReport.ts`)에 넣을 것을 환경마다 읽어 온다.
 *
 * **기간 하나를 정하고, 환경마다 그 기간에 맞는 날짜를 따로 고른다.** 환경마다 배포 날이 달라
 * 같은 날짜 폴더가 다 있으리라는 보장이 없다. 고르는 규칙은 지난주 프리셋과 같다 —
 * 그 날 폴더가 없으면 **그보다 앞의 가장 가까운 날짜**(그날 깔려 있던 것). 스키마 덤프도 같은 규칙.
 */

/**
 * 보고서의 기간 — 지난주 버튼으로 골랐으면 두 금요일, 그 밖에는 지금 비교한 두 날짜.
 * 폴더 이름에서 날짜를 못 읽으면 다른 환경에 맞출 길이 없어 null.
 */
export function reportRange(
  intent: DateIntent,
  compared: { left: string; right: string },
  today: Date
): WeekRange | null {
  if (intent.kind === 'lastWeek') return lastWeekRange(today)
  const a = snapshotSortKey(compared.left)
  const b = snapshotSortKey(compared.right)
  if (!a || !b) return null
  // 환경이 다른 두 날짜를 견주던 중이면 거꾸로일 수 있다 — 기간은 늘 앞 → 뒤
  return a <= b ? { from: a, to: b } : { from: b, to: a }
}

/** 기간을 사람이 읽는 말로 — 보고서 머리의 `기준:` */
export const rangeText = (intent: DateIntent, range: WeekRange): string =>
  `${intent.kind === 'lastWeek' ? '지난주' : '고른 기간'} (${dayText(range.from)} → ${dayText(range.to)} 시점)`

/**
 * 보고서 칸 순서 — 설정(`ENV_FOLDERS`)의 **거꾸로**.
 *
 * 설정은 기본으로 열 환경부터 `운영 · 테스트 · 개발` 순으로 적는 관례라, 뒤집으면 배포가 흘러가는
 * 순서(`개발 → 테스트 → 운영`)가 된다. 보고서는 "테스트에서 먼저 바뀌고 운영에 따라 들어갔나" 를
 * 왼쪽에서 오른쪽으로 읽게 한다. 칸 순서만 따로 적는 설정은 두지 않았다 — 환경이 둘셋뿐이다.
 */
export const reportEnvOrder = (envs: readonly EnvFolder[]): EnvFolder[] => [...envs].reverse()

/** 이미 화면에 있는 비교 — 같은 환경 · 같은 날짜면 다시 묻지 않는다 */
export interface KnownComparison {
  envPath: string
  left: string
  right: string
  /** 제외 목록에 걸린 것을 뺀 파일들 */
  files: ComparedFile[]
}

export interface EnvReportArgs {
  /** 환경 폴더를 붙이지 않은 프리셋 루트 */
  base: SourceConfig
  /** 보고서 칸 순서 그대로. 비어 있으면(환경 설정 없음) 루트를 한 칸으로 */
  envs: readonly EnvFolder[]
  range: WeekRange
  options: DiffOptions
  /** 내 제외 목록 원문 (소스 · 스키마) — 숫자가 화면과 같아야 한다 */
  myExclude: string
  mySchemaExclude: string
  schemaConfigured: boolean
  known: KnownComparison | null
}

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason })

const noFolder = (range: WeekRange): string => `${dayText(range.to)} 이전 날짜가 없습니다`

async function codePart(args: EnvReportArgs, env: EnvFolder): Promise<EnvPart<ComparedFile>> {
  const source = withEnv(args.base, env.path)
  const list = await fetchSnapshots(source)
  const pick = lastWeekSelection(list.items, list.items, true, args.range)
  if (!pick) return fail(noFolder(args.range))

  const done = (files: ComparedFile[]): EnvPart<ComparedFile> => ({ ok: true, ...pick, items: files })
  // 기간 안에 새 날짜 폴더가 없었다 — 견줄 것 없이 0건
  if (pick.left === pick.right) return done([])

  const known = args.known
  if (known && known.envPath === env.path.trim() && known.left === pick.left && known.right === pick.right) {
    return done(known.files)
  }
  const res = await fetchComparison(source, source, pick.left, pick.right, args.options)
  return done(applyLocalExclude(res.files, args.myExclude).files.filter((f) => !f.excluded))
}

async function schemaPart(args: EnvReportArgs, env: EnvFolder): Promise<EnvSchemaPart> {
  const path = env.path.trim()
  const list = await fetchSchemaSnapshots(args.base, path, path)
  const pinned = lastWeekSelection(list.left, list.left, true, args.range)
  if (!pinned) return fail(`스키마 덤프 중 ${noFolder(args.range)}`)

  const wanted = { left: dayText(args.range.from), right: dayText(args.range.to) }
  const schema = await loadSchemaForReport({
    source: args.base,
    leftEnv: path,
    rightEnv: path,
    sameSource: true,
    codeLeft: wanted.left,
    codeRight: wanted.right,
    pinned,
    myExclude: args.mySchemaExclude,
  })
  if (!schema) return fail('이 환경에 스키마 덤프가 없습니다')
  return { ok: true, left: schema.left, right: schema.right, items: schema.tables, wanted, sameDump: schema.sameDump }
}

/** 실패를 그 칸의 사유로 바꾼다 — 한 환경이 안 돼도 나머지는 보고서에 실린다 */
const settle = <T>(job: Promise<T>): Promise<T | { ok: false; reason: string }> =>
  job.catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)))

const ROOT_ONLY: EnvFolder = { id: '', label: '', path: '' }

export async function loadEnvReports(args: EnvReportArgs): Promise<EnvReport[]> {
  const envs = args.envs.length > 0 ? args.envs : [ROOT_ONLY]
  // 환경끼리는 서로 기다릴 일이 없다 — 한꺼번에 묻는다
  return Promise.all(
    envs.map(async (env) => {
      const [code, schema] = await Promise.all([
        settle(codePart(args, env)),
        args.schemaConfigured ? settle(schemaPart(args, env)) : Promise.resolve(null),
      ])
      return { env: env.label, code, schema }
    })
  )
}
