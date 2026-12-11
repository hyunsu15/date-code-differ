#!/usr/bin/env bash
# 날짜 스냅샷 용량 줄이기 — 앞 날짜와 내용이 같은 파일을 하드링크로 묶는다.
#
# 사용:  date-code-diff-snapshot-prune.sh [--once | --dry-run] <루트> [환경 ...]  ·  --stop  ·  --status
#   bash date-code-diff-snapshot-prune.sh /home/deploy/release prod test             백그라운드로 떠서 매일 07:00 에 돈다
#   bash date-code-diff-snapshot-prune.sh --once /home/deploy/release prod test      지금 한 번만 돌린다
#   bash date-code-diff-snapshot-prune.sh --dry-run /home/deploy/release prod test   한 번, 묶을 것만 세고 안 바꾼다
#   bash date-code-diff-snapshot-prune.sh --stop | --status                          백그라운드 멈추기 · 도는지 보기
#   (날짜 폴더가 루트 바로 아래면 환경을 비운다.  로그: 스크립트 옆 .snapshot-prune/prune.log)
#
# 스냅샷이 있는 서버에서 돈다 (하드링크는 같은 파일시스템 안에서만 걸린다).
# 옵션 없이 부르면 자기 자신을 --loop 로 백그라운드에 띄우고(nohup — 터미널을 닫아도 돈다) 바로 돌아온다.
# 이미 떠 있으면 그것을 멈추고 새 루트 · 환경으로 다시 띄운다. --loop 는 매일 RUN_HOUR 시까지 자다가 한 번 돌고 다시 잔다.
# pm2 · cron 같은 바깥 도구를 쓰지 않는다 — 대신 **서버를 다시 켜면 다시 불러야 한다.**
#
# 하는 일 — 환경마다 날짜 폴더를 오래된 순으로 놓고, 바로 앞 날짜의 같은 경로 파일과 바이트가 같으면
# 그 파일을 앞 날짜 파일의 하드링크로 바꾼다. 폴더는 겉보기에 그대로 완전한 스냅샷이고(도구의 find · cksum ·
# cat 에는 일반 파일), 디스크에는 바뀐 파일만 새로 쌓인다. 지우는 것은 없다 — 내용이 같은 파일의 이름만 옮겨 건다.
#
# - 가장 최신 날짜 폴더는 건드리지 않는다. 아직 복사 중이거나 같은 날 다시 덮어쓸 수 있어서다 (다음 날 묶인다).
# - 날짜로 읽히지 않는 폴더(trunk 등)는 건너뛴다. 날짜 읽기는 도구와 같다 (src/lib/fileTypes.ts snapshotSortKey).
# - 끝낸 날짜는 스크립트 옆 .snapshot-prune/done.list 에 적어 다음 실행에서 건너뛴다. 지우면 처음부터 다시 본다.
# - 겹쳐 돌지 않게 잠근다. 종료 코드(--once · --dry-run): 0 정상 · 1 일부 실패 · 2 인자 오류 · 3 이미 실행 중.
#   백그라운드 시작은 0 정상 · 1 띄우지 못함 · 2 인자 오류. --status 는 0 도는 중 · 1 안 도는 중.
#
# ⚠ 스냅샷을 만드는 쪽이 이미 있는 날짜 폴더의 파일을 **제자리에서 덮어쓰면** 묶인 다른 날짜도 같이 바뀐다.
#   날짜 폴더는 한 번 만들면 고치지 않는다 — 다시 뜰 때는 폴더를 지우고 새로 만든다.
set -uo pipefail

# 매일 몇 시에 돌지 (서버 시간대, 0~23)
RUN_HOUR=7

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
STATE_DIR="$SCRIPT_DIR/.snapshot-prune"
DONE_LIST="$STATE_DIR/done.list"
LOCK_DIR="$STATE_DIR/lock"
# 백그라운드 반복의 pid 와 로그
PID_FILE="$STATE_DIR/loop.pid"
LOG_FILE="$STATE_DIR/prune.log"
TMP_SUFFIX=".snapshot-prune-tmp"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
warn() { log "오류: $*" >&2; }

usage() {
  sed -n '3,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die_usage() {
  usage >&2
  warn "$1"
  exit 2
}

# ── 인자 ───────────────────────────────────────────────────────────────
# mode — start: 백그라운드로 띄운다(기본) · once: 지금 한 번 · loop: 매일 RUN_HOUR 시에(백그라운드가 이것으로 돈다)
#        stop · status: 백그라운드 멈추기 · 보기 (루트를 받지 않는다)
dry_run=0
mode="start"
args=()
for arg in "$@"; do
  case "$arg" in
    --once) mode="once" ;;
    --loop) mode="loop" ;;
    --stop) mode="stop" ;;
    --status) mode="status" ;;
    --dry-run) dry_run=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) die_usage "모르는 옵션입니다: $arg" ;;
    *) args+=("$arg") ;;
  esac
done
# 미리보기는 늘 한 번만 — 매일 미리보기만 하는 배치는 쓸 데가 없다
[ "$dry_run" -eq 0 ] || mode="once"

# ── 백그라운드 멈추기 · 보기 ───────────────────────────────────────────
# 떠 있는 반복의 pid. 파일이 없거나 그 프로세스가 죽었으면 빈 문자열
running_pid() {
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    printf '%s' "$pid"
  fi
}

stop_loop() {
  local pid
  pid="$(running_pid)"
  rm -f "$PID_FILE"
  if [ -z "$pid" ]; then
    log "백그라운드에서 돌고 있지 않습니다."
    return 0
  fi
  kill "$pid" 2>/dev/null || true
  # 자는 중이면 바로, 묶는 중이면 그 파일을 끝내고 멈춘다 — 잠시 기다려 확인한다
  local i
  for ((i = 0; i < 50; i++)); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  log "멈췄습니다 (pid $pid)."
}

case "$mode" in
  stop) stop_loop; exit 0 ;;
  status)
    pid="$(running_pid)"
    if [ -z "$pid" ]; then
      log "백그라운드에서 돌고 있지 않습니다."
      exit 1
    fi
    log "돌고 있습니다 (pid $pid) — 매일 $(printf '%02d' "$RUN_HOUR"):00 · 로그: $LOG_FILE"
    exit 0
    ;;
esac

[ "${#args[@]}" -ge 1 ] || die_usage "루트 폴더를 적어 주세요."

root_arg="${args[0]}"
envs=("${args[@]:1}")
[ -d "$root_arg" ] || die_usage "루트 폴더가 없습니다: $root_arg"
ROOT="$(cd "$root_arg" && pwd)"

# 백그라운드에 그대로 넘길 환경 목록 (적은 그대로, 비어 있을 수 있다)
env_args=("${args[@]:1}")
# 환경을 안 적으면 루트 자체가 환경 하나 (빈 문자열) — 빈 배열은 bash 4.3 이하의 set -u 에서 터진다
[ "${#envs[@]}" -gt 0 ] || envs=("")
# 환경은 루트 아래 상대 경로만 — 루트 밖으로 나가지 않게 막는다 (rel/qa 처럼 여러 단은 된다)
for env in "${envs[@]}"; do
  [ -n "$env" ] || continue
  case "/$env/" in
    *"/../"* | *"/./"* | "//"*) die_usage "환경에는 루트 아래 상대 경로만 적습니다: $env" ;;
  esac
done

# ── 날짜 읽기 ──────────────────────────────────────────────────────────
# 폴더명에서 처음 나오는 유효한 yyyy?MM?dd 를 yyyyMMdd 로. 없으면 빈 문자열.
# 도구와 같게 한 글자씩 밀며 본다 — v2_20260801 처럼 앞에 숫자가 붙어도 잡힌다.
date_key() {
  local name="$1" i rest
  for ((i = 0; i < ${#name}; i++)); do
    rest="${name:i}"
    [[ "$rest" =~ ^([0-9]{4})[^0-9]?([0-9]{2})[^0-9]?([0-9]{2}) ]] || continue
    valid_month_day "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" || continue
    printf '%s%s%s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
    return
  done
}

valid_month_day() {
  local mo=$((10#$1)) d=$((10#$2))
  [ "$mo" -ge 1 ] && [ "$mo" -le 12 ] && [ "$d" -ge 1 ] && [ "$d" -le 31 ]
}

# 환경 폴더 아래 날짜 폴더를 오래된 순으로 한 줄씩. 같은 날짜끼리는 이름순.
dated_dirs() {
  local dir="$1" path name key
  for path in "$dir"/*/; do
    [ -d "$path" ] && [ ! -L "${path%/}" ] || continue
    name="$(basename "$path")"
    key="$(date_key "$name")"
    [ -n "$key" ] && printf '%s\t%s\n' "$key" "$name"
  done | LC_ALL=C sort | cut -f2
}

# ── 잠금 ───────────────────────────────────────────────────────────────
# mkdir 은 원자적이라 잠금으로 쓴다. 죽은 프로세스가 남긴 잠금은 pid 로 알아보고 걷어낸다.
# 반환: 0 잡음 · 1 잡을 수 없음 · 3 다른 실행이 쥐고 있음 (loop 가 죽지 않게 exit 하지 않는다)
take_lock() {
  mkdir -p "$STATE_DIR" || { warn "상태 폴더를 만들 수 없습니다: $STATE_DIR"; return 1; }
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    echo $$ > "$LOCK_DIR/pid"
    return 0
  fi
  local pid
  pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    warn "이미 실행 중입니다 (pid $pid). 이번 실행은 건너뜁니다."
    return 3
  fi
  log "지난 실행이 남긴 잠금을 걷어냅니다 (pid ${pid:-없음})."
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR" || { warn "잠글 수 없습니다: $LOCK_DIR"; return 1; }
  echo $$ > "$LOCK_DIR/pid"
}

# 내가 쥔 잠금만 푼다 — 다른 실행의 잠금을 건드리지 않게
release_lock() {
  [ "$(cat "$LOCK_DIR/pid" 2>/dev/null)" = "$$" ] || return 0
  rm -rf "$LOCK_DIR"
}

# ── 한 날짜 묶기 ───────────────────────────────────────────────────────
# 집계 — 날짜 하나마다 link_date 가 채운다
n_linked=0
n_bytes=0
n_already=0

# cur 의 파일 하나를 prev 의 같은 경로 파일과 견줘, 같으면 하드링크로 바꾼다. 실패하면 1.
link_file() {
  local cur="$1" prev="$2" rel="$3"
  local a="$cur/$rel" b="$prev/$rel" tmp size

  [ -f "$b" ] && [ ! -L "$b" ] || return 0
  if [ "$a" -ef "$b" ]; then
    n_already=$((n_already + 1))
    return 0
  fi
  cmp -s "$a" "$b" || return 0

  size="$(wc -c < "$a" | tr -d ' ')"
  n_linked=$((n_linked + 1))
  n_bytes=$((n_bytes + size))
  [ "$dry_run" -eq 0 ] || return 0

  # 임시 이름으로 링크를 만든 뒤 rename — 도구가 읽는 중에도 파일이 없는 순간이 생기지 않는다
  tmp="${a%/*}/.${a##*/}$TMP_SUFFIX"
  if ! ln -f "$b" "$tmp"; then
    warn "하드링크를 만들 수 없습니다 (같은 파일시스템인지 확인): $b"
    return 1
  fi
  mv -f "$tmp" "$a" && return 0
  rm -f "$tmp"
  warn "바꿔 끼울 수 없습니다: $a"
  return 1
}

link_date() {
  local cur="$1" prev="$2" rel
  n_linked=0 n_bytes=0 n_already=0
  while IFS= read -r rel; do
    rel="${rel#./}"
    # 지난 실행이 끊기며 남긴 임시 링크 — 도구 목록에 끼지 않게 치운다
    case "$rel" in
      *"$TMP_SUFFIX") [ "$dry_run" -eq 1 ] || rm -f "$cur/$rel"; continue ;;
    esac
    link_file "$cur" "$prev" "$rel" || return 1
  done < <(cd "$cur" && find . -type f)
}

mb() { awk -v b="$1" 'BEGIN { printf "%.1f MB", b / 1048576 }'; }

# ── 환경 하나 ──────────────────────────────────────────────────────────
total_linked=0
total_bytes=0
failed=0

prune_env() {
  local dir="$1" label="$2" prev="" name cur pair
  local -a names=()
  if [ ! -d "$dir" ]; then
    warn "$label: 폴더가 없습니다 — $dir"
    failed=1
    return
  fi
  while IFS= read -r name; do names+=("$name"); done < <(dated_dirs "$dir")
  if [ "${#names[@]}" -lt 3 ]; then
    log "$label: 날짜 폴더 ${#names[@]}개 — 최신을 빼면 묶을 쌍이 없습니다."
    return
  fi

  # 마지막(최신)은 빼고, 두 번째부터 바로 앞 날짜와 견준다
  for name in "${names[@]:0:${#names[@]}-1}"; do
    cur="$dir/$name"
    pair="$cur	$prev"
    if [ -n "$prev" ] && ! grep -Fxq "$pair" "$DONE_LIST" 2>/dev/null; then
      prune_date "$label" "$cur" "$prev" "$name" "$pair"
    fi
    prev="$cur"
  done
  log "$label: 최신 ${names[${#names[@]}-1]} 은 다음 실행에서 봅니다."
}

prune_date() {
  local label="$1" cur="$2" prev="$3" name="$4" pair="$5"
  if ! link_date "$cur" "$prev"; then
    failed=1
    warn "$label/$name: 중간에 멈췄습니다 — 다음 실행에서 다시 봅니다."
    return
  fi
  total_linked=$((total_linked + n_linked))
  total_bytes=$((total_bytes + n_bytes))
  log "$label/$name: 새로 묶음 ${n_linked}개 ($(mb "$n_bytes")) · 이미 묶임 ${n_already}개"
  [ "$dry_run" -eq 1 ] || printf '%s\n' "$pair" >> "$DONE_LIST"
}

# ── 한 번 돌기 ─────────────────────────────────────────────────────────
# 반환: 0 정상 · 1 일부 실패 · 3 다른 실행이 돌고 있음
run_once() {
  local lock_status=0 label="적용" env
  total_linked=0 total_bytes=0 failed=0
  take_lock || lock_status=$?
  [ "$lock_status" -eq 0 ] || return "$lock_status"

  [ "$dry_run" -eq 0 ] || label="미리보기(--dry-run) — 아무것도 바꾸지 않습니다"
  log "시작: $ROOT · $label"
  for env in "${envs[@]}"; do
    if [ -z "$env" ]; then
      prune_env "$ROOT" "(루트)"
      continue
    fi
    prune_env "$ROOT/$env" "$env"
  done
  log "끝: 새로 묶음 ${total_linked}개 · 줄어든 용량 $(mb "$total_bytes")"

  release_lock
  return "$failed"
}

# ── 매일 RUN_HOUR 시에 (백그라운드에서) ────────────────────────────────
# 다음 RUN_HOUR:00 까지 남은 초. 이미 지났거나 딱 그 시각이면 내일.
seconds_until_run() {
  local h m s now wait
  read -r h m s < <(date '+%H %M %S')
  now=$((10#$h * 3600 + 10#$m * 60 + 10#$s))
  wait=$((RUN_HOUR * 3600 - now))
  [ "$wait" -gt 0 ] || wait=$((wait + 86400))
  echo "$wait"
}

# 자는 sleep 의 pid — 멈출 때 같이 끝낸다 (남겨 두면 하루 가까이 떠 있다)
sleep_pid=""

# 실패해도 멈추지 않는다 — 오늘 실패한 날짜는 done.list 에 안 남아 내일 다시 본다
run_loop() {
  local wait
  mkdir -p "$STATE_DIR"
  echo $$ > "$PID_FILE"
  log "매일 $(printf '%02d' "$RUN_HOUR"):00 에 돕니다 (pid $$) — $ROOT ${env_args[*]+${env_args[*]}}"
  while true; do
    wait="$(seconds_until_run)"
    log "다음 실행까지 $((wait / 3600))시간 $((wait % 3600 / 60))분"
    # 뒤에 두고 wait 로 기다린다 — 앞에서 자면 TERM 을 받아도 sleep 이 끝날 때까지 멈추지 않는다
    sleep "$wait" &
    sleep_pid=$!
    wait "$sleep_pid" || true
    sleep_pid=""
    run_once
  done
}

# 반복이 끝날 때 — 자던 sleep 을 끝내고, 내 pid 가 적혀 있으면 지운다
end_loop() {
  [ -z "$sleep_pid" ] || kill "$sleep_pid" 2>/dev/null || true
  [ "$(cat "$PID_FILE" 2>/dev/null)" != "$$" ] || rm -f "$PID_FILE"
}

# ── 백그라운드로 띄우기 (기본) ─────────────────────────────────────────
# nohup 으로 --loop 를 띄우고 바로 돌아온다. 터미널을 닫아도 돌고, 출력은 로그 파일에 쌓인다.
start_background() {
  local pid
  mkdir -p "$STATE_DIR" || { warn "상태 폴더를 만들 수 없습니다: $STATE_DIR"; exit 1; }
  # 이미 떠 있으면 바꿔 띄운다 — 루트 · 환경을 고쳐 다시 부르는 경우
  [ -z "$(running_pid)" ] || stop_loop

  nohup bash "$SCRIPT_PATH" --loop "$ROOT" ${env_args[@]+"${env_args[@]}"} >> "$LOG_FILE" 2>&1 < /dev/null &
  pid=$!
  echo "$pid" > "$PID_FILE"
  sleep 1
  if ! kill -0 "$pid" 2>/dev/null; then
    warn "백그라운드로 띄우지 못했습니다 — 로그를 보세요: $LOG_FILE"
    tail -n 5 "$LOG_FILE" >&2 2>/dev/null || true
    exit 1
  fi
  log "백그라운드에서 돕니다 (pid $pid) — 매일 $(printf '%02d' "$RUN_HOUR"):00."
  log "로그: tail -f $LOG_FILE · 멈추기: --stop · 지금 한 번: --once"
  log "서버를 다시 켜면 꺼집니다 — 그때 이 명령을 다시 부르세요."
}

# ── 실행 ───────────────────────────────────────────────────────────────
trap release_lock EXIT

case "$mode" in
  start) start_background ;;
  loop)
    # 멈춤(TERM · INT)도 EXIT 를 거치게 한다 — 잠금 · pid 파일 · 자던 sleep 을 치운다
    trap 'end_loop; release_lock' EXIT
    trap 'exit 143' TERM INT
    run_loop
    ;;
  once) run_once; exit $? ;;
esac
