import type { ReportKind } from './report.ts'

/**
 * 본 버튼이 받을 보고서 — **마지막으로 고른 것을 기억한다.** 처음은 통합.
 *
 * 통합을 가장 많이 받는다. 그렇다고 통합으로 못 박으면 스키마만 공지하는 사람은 매번 ▾ 를
 * 눌러야 하고, 지금 탭을 따라가게 두면 통합을 받으려고 매번 ▾ 를 눌러야 했다.
 * 메뉴에서 고르면 그게 본 버튼이 된다(GitHub 병합 버튼과 같은 방식) — 글자가 늘 무엇을
 * 받는지 말해 주니 바뀌어도 헷갈리지 않는다. 이 브라우저에만 남는다.
 */

const STORAGE_KEY = 'cd-report-kind'

/**
 * 메뉴에서 고를 수 있는 보고서 — md 세 가지(`ReportKind`)에 **환경별 HTML**(`htmlReport.ts`)을 더한 것.
 * HTML 은 지금 좌우 한 쌍이 아니라 환경마다 같은 기간을 따로 견준다.
 */
export type ReportChoice = ReportKind | 'html'

export const DEFAULT_REPORT_KIND: ReportChoice = 'all'

const KINDS: readonly ReportChoice[] = ['all', 'code', 'schema', 'html']

/** 모르는 값·빈 값은 통합으로 */
export const parseReportKind = (raw: string | null): ReportChoice =>
  KINDS.find((k) => k === raw) ?? DEFAULT_REPORT_KIND

export function loadReportKind(): ReportChoice {
  try {
    return parseReportKind(localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULT_REPORT_KIND
  }
}

export function saveReportKind(kind: ReportChoice): void {
  try {
    localStorage.setItem(STORAGE_KEY, kind)
  } catch {
    // 저장 실패해도 이번 세션 동작에는 지장이 없다
  }
}

/**
 * 본 버튼이 실제로 받을 것.
 *
 * 스키마 위치가 설정돼 있지 않으면 통합·스키마는 영영 못 받는다 — 그때는 잠긴 버튼을 두지 말고
 * 소스로 내려 준다. HTML 은 스키마 없이도 소스만 담아 받을 수 있어 그대로 둔다.
 * 비교 중이라 잠깐 못 받는 것은 그대로 둔다(곧 풀린다).
 */
export const primaryKind = (chosen: ReportChoice, schemaConfigured: boolean): ReportChoice =>
  schemaConfigured || chosen === 'html' ? chosen : 'code'
