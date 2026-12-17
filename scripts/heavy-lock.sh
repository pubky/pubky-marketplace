#!/usr/bin/env bash
# Fair slots for pre-push work that used to share one heavy.lock.
#
# Each class has its own ticket queue. A process may run only when fewer than
# SLOTS older live tickets exist, then it holds one slot using a portable file
# lock (flock on Linux or Python fcntl.flock on macOS and Linux).
# Each scan drops a ticket whose PID is dead, a zombie, or reused.
# EXIT, INT, and TERM remove the current ticket immediately. SIGKILL cannot
# be caught; the next scan expires that ticket so it cannot block the queue.
#
#   vrt    1 slot   Playwright in Docker. Browsers and /dev/shm are what
#                   exhaust the Docker VM, so this stays exclusive.
#   cargo  2 slots  Rust clippy and tests, plus their Postgres or Neo4j.
#                   Those containers are small next to a 16GB Docker VM, and
#                   the compilers run on the host.
#   node   1 slot   Host typecheck and vitest. Separate from cargo and vrt,
#                   so a Shop typecheck does not wait behind either.
#
# Classes do not exclude each other. A VRT run and two cargo runs can overlap.
#
# Optional disk floor: when both HEAVY_DISK_VOLUMES is non-empty and
# HEAVY_DISK_FLOOR_GIB is greater than 0, vrt and cargo refuse to take a slot
# if a mounted volume has less than HEAVY_DISK_FLOOR_GIB free. Disabled by
# default. A volume that is not mounted is skipped. node is not checked.
#
# HEAVY_LOCK_DIR overrides the directory (defaults to a private 0700 per-user
# path under XDG_STATE_HOME or HOME/.local/state, falling back to an existing
# XDG_RUNTIME_DIR, TMPDIR, or /tmp when an earlier base is unset or unusable).

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "source scripts/heavy-lock.sh" >&2
  exit 1
fi

heavy_strip_trailing_slashes() {
  local p="$1"
  while [ "$p" != "/" ] && [ "${p%/}" != "$p" ]; do
    p="${p%/}"
  done
  printf '%s\n' "$p"
}

heavy_default_base_usable() {
  local base="$1" cand="$2" require_owner="$3" require_base_exists="$4" anc parent
  case "$base" in
    /*) ;;
    *) return 1 ;;
  esac
  [ "$base" != "/" ] || return 1
  if [ "$require_base_exists" = 1 ]; then
    [ -d "$base" ] && [ -x "$base" ] || return 1
    if [ "$require_owner" = 1 ] && [ ! -O "$base" ]; then
      return 1
    fi
  elif [ -e "$base" ] || [ -L "$base" ]; then
    [ -d "$base" ] && [ -x "$base" ] || return 1
    if [ "$require_owner" = 1 ] && [ ! -O "$base" ]; then
      return 1
    fi
  fi
  if [ -e "$cand" ] || [ -L "$cand" ]; then
    return 0
  fi
  anc="$(dirname "$cand")"
  while [ ! -e "$anc" ] && [ ! -L "$anc" ]; do
    parent="$(dirname "$anc")"
    [ "$parent" != "$anc" ] || break
    anc="$parent"
  done
  [ -d "$anc" ] && [ -w "$anc" ] && [ -x "$anc" ] || return 1
  if [ "$require_owner" = 1 ]; then
    [ -O "$anc" ] || return 1
    if [ "$require_base_exists" = 0 ] && [ ! -e "$base" ] && [ ! -L "$base" ]; then
      [ "$anc" != "/" ] && [ ! -k "$anc" ] || return 1
    fi
  fi
  return 0
}

heavy_default_lock_dir() {
  local uid base cand
  uid="$(id -u)"
  if [ -n "${XDG_STATE_HOME:-}" ]; then
    base="$(heavy_strip_trailing_slashes "$XDG_STATE_HOME")"
    cand="${base}/pubky-marketplace/locks"
    if heavy_default_base_usable "$base" "$cand" 1 0; then
      printf '%s\n' "$cand"
      return 0
    fi
  fi
  if [ -n "${HOME:-}" ]; then
    base="$(heavy_strip_trailing_slashes "$HOME")"
    cand="${base}/.local/state/pubky-marketplace/locks"
    if heavy_default_base_usable "$base" "$cand" 1 1; then
      printf '%s\n' "$cand"
      return 0
    fi
  fi
  if [ -n "${XDG_RUNTIME_DIR:-}" ]; then
    base="$(heavy_strip_trailing_slashes "$XDG_RUNTIME_DIR")"
    cand="${base}/pubky-marketplace-locks-${uid}"
    if heavy_default_base_usable "$base" "$cand" 1 1; then
      printf '%s\n' "$cand"
      return 0
    fi
  fi
  if [ -n "${TMPDIR:-}" ]; then
    base="$(heavy_strip_trailing_slashes "$TMPDIR")"
    cand="${base}/pubky-marketplace-locks-${uid}"
    if heavy_default_base_usable "$base" "$cand" 0 1; then
      printf '%s\n' "$cand"
      return 0
    fi
  fi
  printf '/tmp/pubky-marketplace-locks-%s\n' "$uid"
}

if [ -z "${HEAVY_LOCK_DIR:-}" ]; then
  HEAVY_LOCK_DIR="$(heavy_default_lock_dir)"
fi
HEAVY_DISK_FLOOR_GIB="${HEAVY_DISK_FLOOR_GIB:-0}"
HEAVY_DISK_VOLUMES="${HEAVY_DISK_VOLUMES:-}"

heavy_slots() {
  case "$1" in
    vrt) echo 1 ;;
    cargo) echo 2 ;;
    node) echo 1 ;;
    *)
      echo "heavy-lock: unknown class: $1" >&2
      return 1
      ;;
  esac
}

heavy_dir_mode() {
  local dir="$1" m=""
  if m="$(stat -c '%a' "$dir" 2>/dev/null)" && [[ "$m" =~ ^[0-7]+$ ]]; then
    printf '%s\n' "$m"
    return 0
  fi
  if m="$(stat -f '%Lp' "$dir" 2>/dev/null)" && [[ "$m" =~ ^[0-7]+$ ]]; then
    printf '%s\n' "$m"
    return 0
  fi
  echo "heavy-lock: could not inspect permissions of $dir" >&2
  return 1
}

heavy_verify_dir() {
  local dir="$1" parent mode perm
  while [ "$dir" != "/" ] && [ "${dir%/}" != "$dir" ]; do
    dir="${dir%/}"
  done
  if [ -z "$dir" ] || [ -L "$dir" ]; then
    echo "heavy-lock: refusing symlink or empty lock directory: $dir" >&2
    return 1
  fi
  if [ ! -e "$dir" ]; then
    parent="$(dirname "$dir")"
    if [ ! -d "$parent" ]; then
      (umask 077 && mkdir -p "$parent") || return 1
    fi
    (umask 077 && mkdir -m 700 "$dir") 2>/dev/null || true
  fi
  if [ -L "$dir" ] || [ ! -d "$dir" ] || [ ! -O "$dir" ]; then
    echo "heavy-lock: refusing unsafe lock directory (must be user-owned directory, not symlink): $dir" >&2
    return 1
  fi
  mode="$(heavy_dir_mode "$dir")" || return 1
  if ! [[ "$mode" =~ ^[0-7]+$ ]]; then
    echo "heavy-lock: refusing lock directory with unreadable mode: $dir" >&2
    return 1
  fi
  perm=$((8#$mode))
  if [ $((perm & 8#0022)) -ne 0 ]; then
    echo "heavy-lock: refusing group- or world-writable lock directory (mode ${mode}): $dir" >&2
    return 1
  fi
}

heavy_check_lockfile() {
  local lockfile="$1"
  if [ -L "$lockfile" ]; then
    echo "heavy-lock: refusing symlink lockfile: $lockfile" >&2
    return 1
  fi
  if [ -e "$lockfile" ] && { [ ! -f "$lockfile" ] || [ ! -O "$lockfile" ]; }; then
    echo "heavy-lock: refusing unsafe lockfile: $lockfile" >&2
    return 1
  fi
}

heavy_sigpipe_probe_inherited_ign() {
  # In a non-interactive POSIX/Bash shell, a signal inherited as SIG_IGN at
  # execve entry cannot be trapped, so `trap ":" PIPE` leaves `trap -p PIPE`
  # without `:` (empty on Bash 3.2, `trap -- '' SIGPIPE` on Bash 4+).
  BASH_ENV= "${BASH:-bash}" -c '
    trap ":" PIPE 2>/dev/null || true
    case "$(trap -p PIPE 2>/dev/null || true)" in
      *":"*) exit 1 ;;
      *) exit 0 ;;
    esac
  '
}

heavy_sigpipe_ignored() {
  local p
  p="$(trap -p PIPE 2>/dev/null || true)"
  case "$p" in
    "trap -- '' SIGPIPE"|"trap -- '' PIPE")
      return 0
      ;;
  esac
  if [ -n "$p" ]; then
    return 1
  fi
  if [ "${BASH_VERSINFO[0]:-0}" -ge 4 ]; then
    return 1
  fi
  heavy_sigpipe_probe_inherited_ign
}

heavy_flock_probe_cleanup() {
  local probe_pid="${HEAVY_FLOCK_PROBE_PID:-}"
  local probe_isolated="${HEAVY_FLOCK_PROBE_ISOLATED_PGRP:-0}"
  local probe_file="${HEAVY_FLOCK_PROBE_FILE:-}"
  HEAVY_FLOCK_PROBE_PID=""
  HEAVY_FLOCK_PROBE_ISOLATED_PGRP=0
  HEAVY_FLOCK_PROBE_FILE=""
  if [ -n "$probe_pid" ]; then
    heavy_kill_tree_term_then_kill "$probe_pid" "$probe_isolated"
  fi
  if [ -n "$probe_file" ]; then
    rm -f "$probe_file"
  fi
}

heavy_parse_trap_spec() {
  local spec="$1"
  HEAVY_PARSED_TRAP_CMD=""
  [ -n "$spec" ] || return 1
  eval "set -- $spec"
  if [ "${1:-}" = "trap" ] && [ "${2:-}" = "--" ] && [ "$#" -ge 3 ]; then
    HEAVY_PARSED_TRAP_CMD="$3"
    return 0
  fi
  return 1
}

heavy_trap_is_ignored() {
  heavy_parse_trap_spec "$1" && [ -z "${HEAVY_PARSED_TRAP_CMD:-}" ]
}

heavy_flock_probe_finish_exit() {
  local status=$? self="${HEAVY_FLOCK_PROBE_SELF_PID:-}"
  trap '' INT TERM
  HEAVY_FLOCK_PROBE_DEFER_SIGNAL=0
  HEAVY_FLOCK_PROBE_PENDING_SIG=""
  heavy_flock_probe_cleanup
  HEAVY_FLOCK_PROBE_SELF_PID=""
  if [ -n "$self" ] && [ "${HEAVY_SELF:-}" = "$self" ]; then
    heavy_release
  fi
  trap - EXIT
  if [ -n "${HEAVY_FLOCK_PROBE_SAVED_EXIT:-}" ]; then
    eval "$HEAVY_FLOCK_PROBE_SAVED_EXIT"
    HEAVY_FLOCK_PROBE_SAVED_EXIT=""
  fi
  exit "$status"
}

heavy_flock_probe_finish_signal() {
  local sig="$1" self="${HEAVY_FLOCK_PROBE_SELF_PID:-}"
  local saved_sig="" caller_cmd="" has_saved_exit=0
  trap '' INT TERM
  HEAVY_FLOCK_PROBE_DEFER_SIGNAL=0
  HEAVY_FLOCK_PROBE_PENDING_SIG=""
  heavy_flock_probe_cleanup
  HEAVY_FLOCK_PROBE_SELF_PID=""
  if ! [[ "$self" =~ ^[0-9]+$ ]] || [ "$((10#$self))" -le 0 ]; then
    if [ -n "${BASHPID:-}" ]; then
      self="$BASHPID"
    else
      self=""
    fi
  fi
  if [ -n "$self" ] && [ "${HEAVY_SELF:-}" = "$self" ]; then
    heavy_release
  fi
  case "$sig" in
    INT) saved_sig="${HEAVY_FLOCK_PROBE_SAVED_INT:-}" ;;
    TERM) saved_sig="${HEAVY_FLOCK_PROBE_SAVED_TERM:-}" ;;
  esac
  if [ -n "${HEAVY_FLOCK_PROBE_SAVED_EXIT:-}" ]; then
    has_saved_exit=1
  fi
  # Restore caller EXIT/INT/TERM handlers before canceling so both caught
  # signal handlers and EXIT cleanup run on Bash 3.2 and Bash 4+.
  heavy_flock_probe_disarm_traps
  if [ -n "$saved_sig" ] && heavy_parse_trap_spec "$saved_sig"; then
    caller_cmd="$HEAVY_PARSED_TRAP_CMD"
    HEAVY_PARSED_TRAP_CMD=""
    if [ -n "$caller_cmd" ]; then
      # Execute the restored handler directly rather than relying on re-entrant
      # kill -s "$sig" while Bash 3.2 still holds running_trap == sig + 1.
      eval "$caller_cmd"
      case "$sig" in
        INT) exit 130 ;;
        TERM) exit 143 ;;
        *) exit 1 ;;
      esac
    fi
    return 0
  fi
  if [ "$has_saved_exit" -eq 0 ] && [[ "$self" =~ ^[0-9]+$ ]] && [ "$((10#$self))" -gt 0 ]; then
    kill -s "$sig" "$self"
  fi
  case "$sig" in
    INT) exit 130 ;;
    TERM) exit 143 ;;
    *) exit 1 ;;
  esac
}

heavy_flock_probe_on_signal() {
  local sig="$1"
  if [ "${HEAVY_FLOCK_PROBE_DEFER_SIGNAL:-0}" = "1" ]; then
    if [ -z "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" ]; then
      HEAVY_FLOCK_PROBE_PENDING_SIG="$sig"
    fi
    return 0
  fi
  heavy_flock_probe_finish_signal "$sig"
}

heavy_flock_probe_flush_signal() {
  local sig
  HEAVY_FLOCK_PROBE_DEFER_SIGNAL=0
  sig="${HEAVY_FLOCK_PROBE_PENDING_SIG:-}"
  if [ -n "$sig" ]; then
    HEAVY_FLOCK_PROBE_PENDING_SIG=""
    heavy_flock_probe_finish_signal "$sig"
  fi
}

heavy_flock_probe_arm_traps() {
  heavy_flush_subshell_traps
  HEAVY_FLOCK_PROBE_PID=""
  HEAVY_FLOCK_PROBE_ISOLATED_PGRP=0
  HEAVY_FLOCK_PROBE_FILE=""
  HEAVY_FLOCK_PROBE_DEFER_SIGNAL="${1:-0}"
  HEAVY_FLOCK_PROBE_PENDING_SIG=""
  HEAVY_FLOCK_PROBE_SELF_PID=""
  if [ -n "${BASHPID:-}" ]; then
    HEAVY_FLOCK_PROBE_SELF_PID="$BASHPID"
  fi
  HEAVY_FLOCK_PROBE_SAVED_EXIT=$(trap -p EXIT)
  HEAVY_FLOCK_PROBE_SAVED_INT=$(trap -p INT)
  HEAVY_FLOCK_PROBE_SAVED_TERM=$(trap -p TERM)
  trap 'heavy_flock_probe_finish_exit' EXIT
  if ! heavy_trap_is_ignored "$HEAVY_FLOCK_PROBE_SAVED_INT"; then
    trap 'heavy_flock_probe_on_signal INT' INT
  fi
  if ! heavy_trap_is_ignored "$HEAVY_FLOCK_PROBE_SAVED_TERM"; then
    trap 'heavy_flock_probe_on_signal TERM' TERM
  fi
}

heavy_flock_probe_disarm_traps() {
  trap - EXIT INT TERM
  if [ -n "${HEAVY_FLOCK_PROBE_SAVED_EXIT:-}" ]; then
    eval "$HEAVY_FLOCK_PROBE_SAVED_EXIT"
  fi
  if [ -n "${HEAVY_FLOCK_PROBE_SAVED_INT:-}" ]; then
    eval "$HEAVY_FLOCK_PROBE_SAVED_INT"
  fi
  if [ -n "${HEAVY_FLOCK_PROBE_SAVED_TERM:-}" ]; then
    eval "$HEAVY_FLOCK_PROBE_SAVED_TERM"
  fi
  HEAVY_FLOCK_PROBE_SAVED_EXIT=""
  HEAVY_FLOCK_PROBE_SAVED_INT=""
  HEAVY_FLOCK_PROBE_SAVED_TERM=""
  HEAVY_FLOCK_PROBE_ISOLATED_PGRP=0
  HEAVY_FLOCK_PROBE_SELF_PID=""
  HEAVY_FLOCK_PROBE_DEFER_SIGNAL=0
  HEAVY_FLOCK_PROBE_PENDING_SIG=""
}

heavy_flock_supported() {
  local lockfile="$1" flock_bin probe_dir probe_file="" probe_ok=0
  local timeout_raw="${HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS:-5}"
  local timeout_s=5 max_ticks ticks=0 deadline probe_pid="" probe_isolated_pgrp=0 probe_st=0 timed_out=0 had_m=0
  local old_umask had_noclobber=0 attempt cand probe_self_raw="" probe_script="" probe_done_line="" done_rc=""
  local has_pgrep=0
  flock_bin="$(command -v flock 2>/dev/null || true)"
  if [ -z "$flock_bin" ]; then
    return 1
  fi
  if [ "${HEAVY_FLOCK_PROBE_BIN:-}" = "$flock_bin" ]; then
    [ "${HEAVY_FLOCK_PROBE_OK:-0}" = "1" ]
    return $?
  fi
  if [[ "$timeout_raw" =~ ^[0-9]+$ ]] && [ "$((10#$timeout_raw))" -gt 0 ]; then
    timeout_s="$((10#$timeout_raw))"
  fi
  max_ticks=$((timeout_s * 20))
  probe_dir="$(dirname "$lockfile")"
  heavy_verify_dir "$probe_dir" >/dev/null 2>&1 || return 1
  # Arm traps with INT/TERM already deferred across in-process O_CREAT|O_EXCL
  # probe file creation and Bash 3.2 self-PID resolution so cleanup always
  # observes the published path and targets this exact shell/subshell instead
  # of an inherited parent PID.
  heavy_flock_probe_arm_traps 1
  old_umask="$(umask)"
  case "$-" in
    *C*) had_noclobber=1 ;;
  esac
  umask 077
  set -C
  attempt=0
  while [ "$attempt" -lt 32 ]; do
    if [ -n "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" ]; then
      break
    fi
    attempt=$((attempt + 1))
    cand="${probe_dir}/flock-probe.${BASHPID:-$$}.${RANDOM}.${attempt}"
    if { true > "$cand"; } 2>/dev/null; then
      HEAVY_FLOCK_PROBE_FILE="$cand"
      probe_file="$cand"
      break
    fi
  done
  if [ "$had_noclobber" -eq 0 ]; then
    set +C
  fi
  umask "$old_umask"
  if [ -n "$probe_file" ] && [ -z "${HEAVY_FLOCK_PROBE_SELF_PID:-}" ]; then
    sh -c 'trap "" INT TERM; echo "$PPID"' >| "$probe_file" 2>/dev/null || true
    if read -r probe_self_raw < "$probe_file" 2>/dev/null; then
      case "$probe_self_raw" in
        *[!0-9]*|"") ;;
        *) HEAVY_FLOCK_PROBE_SELF_PID="$probe_self_raw" ;;
      esac
    fi
    : >| "$probe_file" 2>/dev/null || true
  fi
  heavy_flock_probe_flush_signal

  if [ -z "$probe_file" ]; then
    heavy_flock_probe_disarm_traps
    return 1
  fi
  if heavy_check_lockfile "$probe_file" >/dev/null 2>&1; then
    if command -v pgrep >/dev/null 2>&1; then
      has_pgrep=1
    fi
    # Isolated probe script (used when setsid, python3, or perl creates a
    # dedicated PGID and pgrep is available): runs unlocked + contended checks
    # in a child with default SIGTERM while the PGID leader catches SIGTERM and
    # stays alive whenever another live process remains in its PGID. Keeping the
    # PGID leader alive pins PID/PGID probe_pid in the kernel until the parent
    # completes SIGKILL teardown of -probe_pid, preventing Bash SIGCHLD
    # auto-reap, reparented-orphan escapes, and PID/PGID reuse races.
    probe_script='
      self_p="$$"
      probe_interrupted=0
      has_other_pgrp_member() {
        local m st_m out pg_rc=0 ps_rc=0
        out="$(pgrep -g "$self_p" 2>/dev/null)" || pg_rc=$?
        if [ "$pg_rc" -gt 1 ]; then
          return 0
        fi
        for m in $out; do
          case "$m" in *[!0-9]*|"") continue ;; esac
          m="$((10#$m))"
          [ "$m" -eq "$self_p" ] && continue
          if kill -0 "$m" 2>/dev/null; then
            ps_rc=0
            st_m="$(ps -o stat= -p "$m" 2>/dev/null)" || ps_rc=$?
            if [ "$ps_rc" -gt 1 ]; then
              return 0
            fi
            st_m="$(printf "%s" "$st_m" | tr -d "[:space:]")"
            case "$st_m" in ""|Z*) ;; *) return 0 ;; esac
          fi
        done
        return 1
      }
      trap "probe_interrupted=1" TERM
      if [ "$probe_interrupted" -eq 1 ]; then
        exit 143
      fi
      (
        trap - TERM
        BASH_ENV="" "$1" -n -E 75 --close -- "$2" "$3" -c "exit 0" \
          && BASH_ENV="" "$1" --close -- "$2" "$3" -c '\''
            st=0
            "$1" -n -E 75 --close -- "$2" "$3" -c "exit 0" >/dev/null 2>&1 || st=$?
            [ "$st" -eq 75 ]
          '\'' _ "$1" "$2" "$3"
      ) &
      work_pid=$!
      rc=0
      while [ "$probe_interrupted" -eq 0 ]; do
        rc=0
        wait "$work_pid" || rc=$?
        if [ "$probe_interrupted" -eq 1 ] || ! kill -0 "$work_pid" 2>/dev/null; then
          break
        fi
      done
      if [ "$probe_interrupted" -eq 0 ]; then
        if has_other_pgrp_member; then
          if [ "$probe_interrupted" -eq 0 ]; then
            printf "DONE:%s:HOLD\n" "$rc" >| "$2" 2>/dev/null || true
          fi
          h=0
          while [ "$probe_interrupted" -eq 0 ] && [ "$h" -lt 1500 ] && has_other_pgrp_member; do
            sleep 0.02
            h=$((h + 1))
          done
        fi
      fi
      if [ "$probe_interrupted" -eq 1 ]; then
        h=0
        while [ "$h" -lt 1500 ] && has_other_pgrp_member; do
          sleep 0.02
          h=$((h + 1))
        done
        exit 143
      fi
      exit "$rc"
    '
    # Defer INT/TERM across probe fork and PID publication so a signal between
    # spawning the background tree and storing HEAVY_FLOCK_PROBE_PID cannot
    # leak the probe process tree. Process-group isolation and reparented-orphan
    # teardown apply when setsid, python3, or perl (plus pgrep) is available.
    # Minimal hosts lacking all three fall back to direct execution with fresh
    # unreaped-root pgrep -P teardown (without reparented-orphan PGID claims).
    HEAVY_FLOCK_PROBE_DEFER_SIGNAL=1
    case "$-" in
      *m*)
        had_m=1
        set +m 2>/dev/null || true
        ;;
    esac
    if [ -z "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" ]; then
      if [ "$has_pgrep" -eq 1 ] && command -v setsid >/dev/null 2>&1; then
        probe_isolated_pgrp=1
        BASH_ENV='' setsid "${BASH:-bash}" -c "$probe_script" _ "$flock_bin" "$probe_file" "${BASH:-bash}" </dev/null >/dev/null 2>&1 &
      elif [ "$has_pgrep" -eq 1 ] && command -v python3 >/dev/null 2>&1; then
        probe_isolated_pgrp=1
        BASH_ENV='' python3 -B -c 'import os, sys; os.setpgrp(); os.execvp(sys.argv[1], sys.argv[1:])' \
          "${BASH:-bash}" -c "$probe_script" _ "$flock_bin" "$probe_file" "${BASH:-bash}" </dev/null >/dev/null 2>&1 &
      elif [ "$has_pgrep" -eq 1 ] && command -v perl >/dev/null 2>&1; then
        probe_isolated_pgrp=1
        BASH_ENV='' perl -e 'setpgrp(0, 0); exec { $ARGV[0] } @ARGV; exit 127' -- \
          "${BASH:-bash}" -c "$probe_script" _ "$flock_bin" "$probe_file" "${BASH:-bash}" </dev/null >/dev/null 2>&1 &
      else
        probe_isolated_pgrp=0
        probe_script='
          BASH_ENV="" "$1" -n -E 75 --close -- "$2" "$3" -c "exit 0" \
            && BASH_ENV="" "$1" --close -- "$2" "$3" -c '\''
              st=0
              "$1" -n -E 75 --close -- "$2" "$3" -c "exit 0" >/dev/null 2>&1 || st=$?
              [ "$st" -eq 75 ]
            '\'' _ "$1" "$2" "$3"
        '
        BASH_ENV='' "${BASH:-bash}" -c "$probe_script" _ "$flock_bin" "$probe_file" "${BASH:-bash}" </dev/null >/dev/null 2>&1 &
      fi
      probe_pid=$!
      HEAVY_FLOCK_PROBE_PID="$probe_pid"
      HEAVY_FLOCK_PROBE_ISOLATED_PGRP="$probe_isolated_pgrp"
    fi
    if [ "$had_m" = 1 ]; then
      set -m 2>/dev/null || true
    fi
    heavy_flock_probe_flush_signal

    if [ -n "$probe_pid" ]; then
      deadline=$(( $(date +%s) + timeout_s ))
      while ! heavy_pid_gone "$probe_pid"; do
        if [ "$probe_isolated_pgrp" = "1" ] && [ -s "$probe_file" ]; then
          probe_done_line=""
          read -r probe_done_line < "$probe_file" 2>/dev/null || true
          case "$probe_done_line" in
            DONE:*:HOLD)
              done_rc="${probe_done_line#DONE:}"
              done_rc="${done_rc%:HOLD}"
              case "$done_rc" in
                ""|*[!0-9]*) done_rc="1" ;;
                *) done_rc="$((10#$done_rc))" ;;
              esac
              break
              ;;
          esac
        fi
        if [ "$ticks" -ge "$max_ticks" ] || [ "$(date +%s)" -gt "$deadline" ]; then
          timed_out=1
          break
        fi
        sleep 0.05
        ticks=$((ticks + 1))
      done
      if [ "$timed_out" -eq 1 ]; then
        HEAVY_FLOCK_PROBE_DEFER_SIGNAL=1
        if [ -n "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" ]; then
          heavy_flock_probe_flush_signal
        fi
        heavy_kill_tree_term_then_kill "$probe_pid" "$probe_isolated_pgrp"
        HEAVY_FLOCK_PROBE_PID=""
        HEAVY_FLOCK_PROBE_ISOLATED_PGRP=0
        heavy_flock_probe_flush_signal
        probe_ok=0
      elif [ -n "$done_rc" ]; then
        # Probe completed with exit code done_rc while residual processes still
        # existed in its isolated PGID; drain -probe_pid while probe_pid pins
        # the PGID, then preserve done_rc unless interrupted by a signal.
        HEAVY_FLOCK_PROBE_DEFER_SIGNAL=1
        if [ -n "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" ]; then
          heavy_flock_probe_flush_signal
        fi
        heavy_kill_tree_term_then_kill "$probe_pid" "$probe_isolated_pgrp"
        HEAVY_FLOCK_PROBE_PID=""
        HEAVY_FLOCK_PROBE_ISOLATED_PGRP=0
        heavy_flock_probe_flush_signal
        if [ "$done_rc" -eq 0 ]; then
          probe_ok=1
        fi
      else
        HEAVY_FLOCK_PROBE_DEFER_SIGNAL=1
        if [ -n "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" ]; then
          heavy_flock_probe_flush_signal
        fi
        wait "$probe_pid" || probe_st=$?
        HEAVY_FLOCK_PROBE_PID=""
        HEAVY_FLOCK_PROBE_ISOLATED_PGRP=0
        heavy_flock_probe_flush_signal
        if [ "$probe_st" -eq 0 ]; then
          probe_ok=1
        fi
      fi
    fi
  fi
  rm -f "$probe_file"
  HEAVY_FLOCK_PROBE_FILE=""
  heavy_flock_probe_disarm_traps
  HEAVY_FLOCK_PROBE_BIN="$flock_bin"
  HEAVY_FLOCK_PROBE_OK="$probe_ok"
  [ "$probe_ok" = "1" ]
}

heavy_with_lock() {
  local do_exec=0 mode lockfile backend="${HEAVY_LOCK_BACKEND:-auto}" sigpipe_ign=0
  if [ "${1:-}" = "--exec" ]; then
    do_exec=1
    shift
  fi
  mode="$1"
  lockfile="$2"
  shift 2
  heavy_check_lockfile "$lockfile" || return 1
  if [ "$backend" = auto ]; then
    if heavy_flock_supported "$lockfile"; then
      backend=flock
    elif command -v python3 >/dev/null 2>&1; then
      backend=python3
    else
      echo "heavy-lock: need a compatible flock or python3 on PATH" >&2
      return 1
    fi
  fi
  case "$backend" in
    flock)
      if [ ! -e "$lockfile" ]; then
        (umask 077 && : >> "$lockfile") 2>/dev/null || true
      fi
      heavy_check_lockfile "$lockfile" || return 1
      if [ "$mode" = try ]; then
        set -- flock -n -E 75 --close -- "$lockfile" "$@"
      else
        set -- flock --close -- "$lockfile" "$@"
      fi
      ;;
    python3)
      if heavy_sigpipe_ignored; then
        sigpipe_ign=1
      fi
      set -- python3 -B -c '
import errno, fcntl, os, signal, stat, subprocess, sys

def main():
    mode, lockfile, sigpipe_ign = sys.argv[1], sys.argv[2], sys.argv[3]
    cmd = sys.argv[4:]
    if not cmd:
        return 1
    oflags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    fd = os.open(lockfile, oflags, 0o600)
    os.set_inheritable(fd, False)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid():
            return 1
        flags = fcntl.LOCK_EX | (fcntl.LOCK_NB if mode == "try" else 0)
        while True:
            try:
                fcntl.flock(fd, flags)
                break
            except InterruptedError:
                continue
            except BlockingIOError:
                return 75
        proc = None
        pending_sig = None
        def forward(signum, _frame):
            nonlocal pending_sig
            if proc is not None and proc.returncode is None:
                try:
                    os.kill(proc.pid, signum)
                except ProcessLookupError:
                    pass
            else:
                pending_sig = signum
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            if signal.getsignal(sig) != signal.SIG_IGN:
                signal.signal(sig, forward)
        if pending_sig is not None:
            return 128 + pending_sig
        preexec = None
        if sigpipe_ign == "1" and hasattr(signal, "SIGPIPE"):
            def ignore_sigpipe():
                signal.signal(signal.SIGPIPE, signal.SIG_IGN)
            preexec = ignore_sigpipe
        try:
            proc = subprocess.Popen(cmd, close_fds=False, preexec_fn=preexec)
        except FileNotFoundError:
            return 127
        except PermissionError:
            return 126
        except OSError as exc:
            if exc.errno == errno.ENOENT:
                return 127
            if exc.errno in (errno.EACCES, errno.EISDIR, errno.ENOEXEC):
                return 126
            raise
        if pending_sig is not None and proc.returncode is None:
            try:
                os.kill(proc.pid, pending_sig)
            except ProcessLookupError:
                pass
        while True:
            try:
                rc = proc.wait()
                break
            except InterruptedError:
                continue
        proc = None
        return rc if rc >= 0 else 128 + (-rc)
    finally:
        os.close(fd)

sys.exit(main())
' "$mode" "$lockfile" "$sigpipe_ign" "$@"
      ;;
    *)
      echo "heavy-lock: unknown lock backend: $backend" >&2
      return 1
      ;;
  esac
  if [ "$do_exec" = 1 ]; then
    exec "$@"
  else
    "$@"
  fi
}

# 0 when every configured mounted volume has at least the floor free.
# Otherwise prints the refusal and returns 1.
heavy_disk_ok() {
  local class="$1" vol free_kib free_gib status=0
  case "$class" in
    vrt|cargo) ;;
    *) return 0 ;;
  esac
  if ! [[ "${HEAVY_DISK_FLOOR_GIB:-0}" =~ ^[0-9]+$ ]]; then
    echo "heavy-lock: HEAVY_DISK_FLOOR_GIB must be a non-negative integer (got '${HEAVY_DISK_FLOOR_GIB:-}')" >&2
    return 1
  fi
  if [ -z "$HEAVY_DISK_VOLUMES" ] || [ "$((10#${HEAVY_DISK_FLOOR_GIB:-0}))" -le 0 ]; then
    return 0
  fi
  for vol in $HEAVY_DISK_VOLUMES; do
    [ -d "$vol" ] || continue
    free_kib=$(df -Pk "$vol" 2>/dev/null | awk 'NR == 2 { print $4 }')
    [[ "$free_kib" =~ ^[0-9]+$ ]] || continue
    free_gib=$((free_kib / 1048576))
    if [ "$free_gib" -lt "$((10#${HEAVY_DISK_FLOOR_GIB:-0}))" ]; then
      echo "heavy-lock: refusing class=${class}: ${vol} has ${free_gib} GiB free, floor is ${HEAVY_DISK_FLOOR_GIB} GiB" >&2
      status=1
    fi
  done
  if [ "$status" -ne 0 ]; then
    echo "heavy-lock: free disk space or adjust HEAVY_DISK_FLOOR_GIB / HEAVY_DISK_VOLUMES" >&2
  fi
  return "$status"
}

etime_to_seconds() {
  local t="$1" days=0 n a b c
  t="${t#-}"
  if [[ "$t" == *-* ]]; then
    days="${t%%-*}"
    t="${t#*-}"
  fi
  [[ "$days" =~ ^[0-9]+$ ]] || return 1
  n=$(printf '%s\n' "$t" | awk -F: '{print NF}')
  IFS=: read -r a b c <<< "$t"
  a="${a:-0}"
  b="${b:-0}"
  c="${c:-0}"
  [[ "$a" =~ ^[0-9]+$ && "$b" =~ ^[0-9]+$ && "$c" =~ ^[0-9]+$ ]] || return 1
  a=$((10#$a))
  b=$((10#$b))
  c=$((10#$c))
  days=$((10#$days))
  if [ "$n" -le 1 ]; then
    echo "$a"
  elif [ "$n" -eq 2 ]; then
    echo $((days * 86400 + a * 60 + b))
  else
    echo $((days * 86400 + a * 3600 + b * 60 + c))
  fi
}

heavy_release() {
  local ticket="${HEAVY_TICKET:-}"
  local marker="${HEAVY_MARKER:-}"
  local wait_err="${HEAVY_WAIT_ERR:-}"
  HEAVY_TICKET=""
  HEAVY_MARKER=""
  HEAVY_WAIT_ERR=""
  if [ -n "$ticket" ]; then
    rm -f "$ticket"
  fi
  if [ -n "$marker" ]; then
    rm -f "$marker"
  fi
  if [ -n "$wait_err" ]; then
    rm -f "$wait_err"
  fi
}

heavy_pid_gone() {
  local pid="$1" state
  if ! [[ "$pid" =~ ^[0-9]+$ ]] || [ "$((10#$pid))" -le 0 ]; then
    return 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  state=$(ps -o stat= -p "$pid" 2>/dev/null | tr -d '[:space:]' || true)
  case "$state" in
    Z*) return 0 ;;
  esac
  return 1
}

heavy_signal_tree() {
  local sig="$1" root="$2" skip_root="${3:-0}" track_signaled="${4:-0}"
  local pid child seen idx=0 start=0
  local -a pids=()
  if ! [[ "$root" =~ ^[0-9]+$ ]] || [ "$((10#$root))" -le 0 ]; then
    return 0
  fi
  root="$((10#$root))"
  pids=("$root")
  seen=" ${root} "
  # Snapshot all descendants in breadth-first (parent-before-child) order
  # before sending any signal so children are not missed after a parent exits
  # and waiting shells receive the signal before a dying child wakes wait.
  while [ "$idx" -lt "${#pids[@]}" ]; do
    pid="${pids[$idx]}"
    idx=$((idx + 1))
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      if ! [[ "$child" =~ ^[0-9]+$ ]] || [ "$((10#$child))" -le 0 ]; then
        continue
      fi
      child="$((10#$child))"
      case "$seen" in
        *" ${child} "*) continue ;;
      esac
      seen="${seen}${child} "
      pids+=("$child")
    done
  done
  # When skip_root=1 (for the lock-holder supervisor), signal descendants only
  # when any exist so the supervisor stays alive holding the slot lock until
  # its foreground child exits (including graceful SIGTERM cleanup).
  if [ "$skip_root" = 1 ] && [ "${#pids[@]}" -gt 1 ]; then
    start=1
  fi
  idx="$start"
  while [ "$idx" -lt "${#pids[@]}" ]; do
    pid="${pids[$idx]}"
    idx=$((idx + 1))
    if [ "$track_signaled" = 1 ]; then
      case "${HEAVY_SIGNALED_PIDS:- }" in
        *" ${pid} "*) continue ;;
      esac
      HEAVY_SIGNALED_PIDS="${HEAVY_SIGNALED_PIDS:- }${pid} "
    fi
    kill -s "$sig" "$pid" 2>/dev/null || true
  done
}

# Resolve a process's PGID as a positive base-10 integer, or return non-zero.
heavy_pid_pgid() {
  local pid="$1" pgid
  if ! [[ "$pid" =~ ^[0-9]+$ ]] || [ "$((10#$pid))" -le 0 ]; then
    return 1
  fi
  pgid="$(ps -o pgid= -p "$((10#$pid))" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ "$pgid" =~ ^[0-9]+$ ]] && [ "$((10#$pgid))" -gt 0 ]; then
    printf '%s\n' "$((10#$pgid))"
    return 0
  fi
  return 1
}

# Return 0 when at least one non-zombie process currently exists in PGID pgid.
heavy_pgrp_has_live_member() {
  local pgid="$1" member
  for member in $(pgrep -g "$pgid" 2>/dev/null || true); do
    if ! [[ "$member" =~ ^[0-9]+$ ]] || [ "$((10#$member))" -le 0 ]; then
      continue
    fi
    if ! heavy_pid_gone "$((10#$member))"; then
      return 0
    fi
  done
  return 1
}

# Freshly walk and signal live descendants rooted at an alive root PID without
# caching descendant PIDs across sleeps (bare fallback when no PGID isolator
# is installed). Passes direction=reverse to signal children before parents.
heavy_signal_live_tree() {
  local root="$1" sig="$2" direction="${3:-forward}" pid child seen idx
  local -a pids=()
  if heavy_pid_gone "$root"; then
    return 0
  fi
  pids=("$root")
  seen=" ${root} "
  idx=0
  while [ "$idx" -lt "${#pids[@]}" ]; do
    pid="${pids[$idx]}"
    idx=$((idx + 1))
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      if ! [[ "$child" =~ ^[0-9]+$ ]] || [ "$((10#$child))" -le 0 ]; then
        continue
      fi
      child="$((10#$child))"
      case "$seen" in
        *" ${child} "*) continue ;;
      esac
      seen="${seen}${child} "
      pids+=("$child")
    done
  done
  if [ "$direction" = "reverse" ]; then
    idx=$(( ${#pids[@]} - 1 ))
    while [ "$idx" -ge 0 ]; do
      if ! heavy_pid_gone "${pids[$idx]}"; then
        kill -s "$sig" "${pids[$idx]}" 2>/dev/null || true
      fi
      idx=$((idx - 1))
    done
  else
    idx=0
    while [ "$idx" -lt "${#pids[@]}" ]; do
      if ! heavy_pid_gone "${pids[$idx]}"; then
        kill -s "$sig" "${pids[$idx]}" 2>/dev/null || true
      fi
      idx=$((idx + 1))
    done
  fi
}

# Terminate a probe process tree with SIGTERM then SIGKILL.
# When isolated_pgrp=1 (setsid, python3, or perl plus pgrep available),
# teardown signals only the kernel-pinned root PID or isolated root PGID -$root
# while root is alive/unreaped (never caching descendant PIDs across sleeps,
# never tracking non-root PGIDs, and never signaling self_pgid). On minimal
# hosts lacking all three isolators (isolated_pgrp=0), falls back to fresh
# unreaped-root pgrep -P walks without negative-PGID signals or
# reparented-orphan cleanup claims.
heavy_kill_tree_term_then_kill() {
  local root="$1" isolated_pgrp="${2:-0}"
  local self_pid="" self_pgid="" root_pgid="" pgrp_active=0 i
  if ! [[ "$root" =~ ^[0-9]+$ ]] || [ "$((10#$root))" -le 0 ]; then
    return 0
  fi
  root="$((10#$root))"
  if [ -n "${HEAVY_FLOCK_PROBE_SELF_PID:-}" ] \
    && [[ "${HEAVY_FLOCK_PROBE_SELF_PID}" =~ ^[0-9]+$ ]] \
    && [ "$((10#${HEAVY_FLOCK_PROBE_SELF_PID}))" -gt 0 ]; then
    self_pid="$((10#${HEAVY_FLOCK_PROBE_SELF_PID}))"
  elif [ -n "${BASHPID:-}" ]; then
    self_pid="$((10#$BASHPID))"
  else
    self_pid="$((10#$$))"
  fi
  self_pgid="$(heavy_pid_pgid "$self_pid" || true)"

  if [ "$isolated_pgrp" = "1" ] && [ -n "$self_pgid" ] && [ "$root" -ne "$self_pgid" ]; then
    root_pgid="$(heavy_pid_pgid "$root" || true)"
    if [ "$root_pgid" = "$root" ]; then
      pgrp_active=1
      kill -s TERM -- "-$root" 2>/dev/null || true
    elif ! heavy_pid_gone "$root"; then
      kill -s TERM "$root" 2>/dev/null || true
    fi

    for i in 1 2 3 4 5; do
      root_pgid="$(heavy_pid_pgid "$root" || true)"
      if [ "$pgrp_active" -eq 0 ] && [ "$root_pgid" = "$root" ]; then
        pgrp_active=1
        kill -s TERM -- "-$root" 2>/dev/null || true
      fi
      if heavy_pid_gone "$root"; then
        if [ "$root_pgid" != "$root" ] || ! heavy_pgrp_has_live_member "$root"; then
          break
        fi
      fi
      sleep 0.05
    done

    root_pgid="$(heavy_pid_pgid "$root" || true)"
    if [ "$root_pgid" = "$root" ]; then
      pgrp_active=1
      kill -s KILL -- "-$root" 2>/dev/null || true
    elif ! heavy_pid_gone "$root"; then
      kill -s KILL "$root" 2>/dev/null || true
    fi

    for i in 1 2 3 4 5 6 7 8 9 10; do
      root_pgid="$(heavy_pid_pgid "$root" || true)"
      if [ "$root_pgid" = "$root" ]; then
        if heavy_pid_gone "$root" && ! heavy_pgrp_has_live_member "$root"; then
          break
        fi
        kill -s KILL -- "-$root" 2>/dev/null || true
      elif heavy_pid_gone "$root"; then
        break
      else
        kill -s KILL "$root" 2>/dev/null || true
      fi
      sleep 0.02
    done
    wait "$root" 2>/dev/null || true
    return 0
  fi

  # Bare fallback (no setsid/python3/perl isolator): cannot isolate a PGID or
  # discover processes already reparented to PID 1 before teardown starts.
  # Stop parents top-down and immediately SIGKILL bottom-up via fresh pgrep -P
  # walks (no grace sleep caching descendant PIDs, no negative-PGID signals) so
  # live children are not reparented mid-teardown.
  heavy_signal_live_tree "$root" STOP forward
  heavy_signal_live_tree "$root" KILL reverse
  for i in 1 2 3 4 5; do
    if heavy_pid_gone "$root"; then
      break
    fi
    heavy_signal_live_tree "$root" KILL reverse
    sleep 0.02
  done
  wait "$root" 2>/dev/null || true
}

# Installed only while this shell owns a ticket. Previous handlers are put
# back when the command returns. A signal re-raises itself so the exit status
# stays the signal.
heavy_finish_exit() {
  local status=$?
  heavy_release
  trap - EXIT
  if [ -n "${HEAVY_SAVED_EXIT:-}" ]; then
    eval "$HEAVY_SAVED_EXIT"
  fi
  exit "$status"
}

heavy_snapshot_subtree() {
  local root="$1" idx=0 pid child
  local -a queue=()
  if ! [[ "$root" =~ ^[0-9]+$ ]] || [ "$((10#$root))" -le 0 ]; then
    return 0
  fi
  root="$((10#$root))"
  queue=("$root")
  while [ "$idx" -lt "${#queue[@]}" ]; do
    pid="${queue[$idx]}"
    idx=$((idx + 1))
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      if ! [[ "$child" =~ ^[0-9]+$ ]] || [ "$((10#$child))" -le 0 ]; then
        continue
      fi
      child="$((10#$child))"
      case "${HEAVY_TRACK_SEEN:- }" in
        *" ${child} "*) continue ;;
      esac
      HEAVY_TRACK_SEEN="${HEAVY_TRACK_SEEN:- }${child} "
      HEAVY_TRACK_PIDS+=("$child")
      HEAVY_TRACK_PPIDS+=("$pid")
      queue+=("$child")
    done
  done
}

heavy_signal_once() {
  local sig="$1" pid="$2"
  if ! [[ "$pid" =~ ^[0-9]+$ ]] || [ "$((10#$pid))" -le 0 ]; then
    return 0
  fi
  pid="$((10#$pid))"
  case "${HEAVY_SIGNALED_PIDS:- }" in
    *" ${pid} "*) return 0 ;;
  esac
  # Record existing children before signaling pid so non-forwarding parents
  # that exit immediately still have their surviving children promoted, while
  # forwarding parents (such as npm) keep sole delivery to pre-existing children.
  if [ "${3:-}" != snapshotted ]; then
    heavy_snapshot_subtree "$pid"
  fi
  HEAVY_SIGNALED_PIDS="${HEAVY_SIGNALED_PIDS:- }${pid} "
  HEAVY_SIGNALED_LIST+=("$pid")
  kill -s "$sig" "$pid" 2>/dev/null || true
}

heavy_signal_payload() {
  local sig="$1" pid="$2" idx=0 count
  heavy_signal_once "$sig" "$pid"
  if [ "${heavy_shell_waits_for_child:-0}" -eq 1 ]; then
    # signal_once captured these children before notifying the shell, even
    # if it has since exited. Each command owns delivery to its own children.
    count="${#HEAVY_TRACK_PIDS[@]}"
    while [ "$idx" -lt "$count" ]; do
      if [ "${HEAVY_TRACK_PPIDS[$idx]}" -eq "$pid" ]; then
        heavy_signal_once "$sig" "${HEAVY_TRACK_PIDS[$idx]}"
      fi
      idx=$((idx + 1))
    done
  fi
}

heavy_signal_frontier_start() {
  local sig="$1" holder="$2" k=0 signaled_child=0 pid ppid
  if ! [[ "$holder" =~ ^[0-9]+$ ]] || [ "$((10#$holder))" -le 0 ]; then
    return 0
  fi
  holder="$((10#$holder))"
  heavy_snapshot_subtree "$holder"
  if [ "${heavy_shell_waits_for_child:-0}" -eq 1 ] && [ "${#HEAVY_TRACK_PIDS[@]}" -eq 0 ]; then
    # A payload can start while we inspect the holder. Choose the recipients
    # from the final snapshot; a later scan must not mark an unsignaled task seen.
    heavy_snapshot_subtree "$holder"
  fi
  while [ "$k" -lt "${#HEAVY_TRACK_PIDS[@]}" ]; do
    pid="${HEAVY_TRACK_PIDS[$k]}"
    ppid="${HEAVY_TRACK_PPIDS[$k]}"
    k=$((k + 1))
    if [ "$ppid" -eq "$holder" ]; then
      heavy_signal_payload "$sig" "$pid"
      signaled_child=1
    fi
  done
  if [ "$signaled_child" -eq 0 ]; then
    if [ "${heavy_shell_waits_for_child:-0}" -eq 1 ]; then
      heavy_signal_once "$sig" "$holder" snapshotted
    else
      heavy_signal_once "$sig" "$holder"
    fi
  fi
}

heavy_promote_orphaned_descendants() {
  local sig="$1" k=0 count="${#HEAVY_TRACK_PIDS[@]}" pid ppid
  while [ "$k" -lt "$count" ]; do
    pid="${HEAVY_TRACK_PIDS[$k]}"
    ppid="${HEAVY_TRACK_PPIDS[$k]}"
    k=$((k + 1))
    case "${HEAVY_SIGNALED_PIDS:- }" in
      *" ${pid} "*) continue ;;
    esac
    if heavy_pid_gone "$pid"; then
      continue
    fi
    if heavy_pid_gone "$ppid"; then
      heavy_signal_once "$sig" "$pid"
    fi
  done
}

heavy_signal_new_descendants() {
  local sig="$1" holder="$2" k=0 parent child
  local -a parents=()
  if [[ "$holder" =~ ^[0-9]+$ ]] && [ "$((10#$holder))" -gt 0 ]; then
    holder="$((10#$holder))"
    if ! heavy_pid_gone "$holder"; then
      parents+=("$holder")
    fi
  else
    holder=""
  fi
  while [ "$k" -lt "${#HEAVY_SIGNALED_LIST[@]}" ]; do
    parent="${HEAVY_SIGNALED_LIST[$k]}"
    k=$((k + 1))
    if [ -n "$holder" ] && [ "$parent" -eq "$holder" ]; then
      continue
    fi
    if ! heavy_pid_gone "$parent"; then
      parents+=("$parent")
    fi
  done
  k=0
  while [ "$k" -lt "${#parents[@]}" ]; do
    parent="${parents[$k]}"
    k=$((k + 1))
    for child in $(pgrep -P "$parent" 2>/dev/null || true); do
      if ! [[ "$child" =~ ^[0-9]+$ ]] || [ "$((10#$child))" -le 0 ]; then
        continue
      fi
      child="$((10#$child))"
      case "${HEAVY_TRACK_SEEN:- }" in
        *" ${child} "*) continue ;;
      esac
      HEAVY_TRACK_SEEN="${HEAVY_TRACK_SEEN:- }${child} "
      HEAVY_TRACK_PIDS+=("$child")
      HEAVY_TRACK_PPIDS+=("$parent")
      if [ "$parent" = "$holder" ]; then
        heavy_signal_payload "$sig" "$child"
      else
        heavy_signal_once "$sig" "$child"
      fi
    done
  done
}

heavy_has_live_unsignaled_tracked() {
  local k=0 pid
  while [ "$k" -lt "${#HEAVY_TRACK_PIDS[@]}" ]; do
    pid="${HEAVY_TRACK_PIDS[$k]}"
    k=$((k + 1))
    case "${HEAVY_SIGNALED_PIDS:- }" in
      *" ${pid} "*) continue ;;
    esac
    if ! heavy_pid_gone "$pid"; then
      return 0
    fi
  done
  return 1
}

heavy_finish_signal() {
  local sig="$1" child_sig child self holder_pid marker i
  local HEAVY_SIGNALED_PIDS=" "
  local -a HEAVY_SIGNALED_LIST=()
  local HEAVY_TRACK_SEEN=" "
  local -a HEAVY_TRACK_PIDS=()
  local -a HEAVY_TRACK_PPIDS=()
  self="${HEAVY_SELF:-$$}"
  holder_pid="${HEAVY_HOLDER_PID:-}"
  marker="${HEAVY_MARKER:-}"
  HEAVY_HOLDER_PID=""
  child_sig="$sig"
  if [ "$child_sig" = INT ]; then
    # POSIX async children forked without monitor mode ignore SIGINT; send
    # SIGTERM to cancel them while still re-raising SIGINT on this shell.
    child_sig=TERM
  fi
  heavy_release
  if [ -n "$holder_pid" ]; then
    heavy_signal_frontier_start "$child_sig" "$holder_pid"
    for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
      heavy_promote_orphaned_descendants "$child_sig"
      if heavy_pid_gone "$holder_pid" && ! heavy_has_live_unsignaled_tracked; then
        break
      fi
      sleep 0.05
      if [ "$i" -eq 4 ] || [ "$i" -eq 10 ]; then
        heavy_signal_new_descendants "$child_sig" "$holder_pid"
      fi
    done
    heavy_promote_orphaned_descendants "$child_sig"
    if heavy_pid_gone "$holder_pid"; then
      wait "$holder_pid" 2>/dev/null || true
    fi
    if [ -n "$marker" ]; then
      rm -f "$marker"
    fi
  fi
  for child in $(pgrep -P "$self" 2>/dev/null || true); do
    if [ -n "$holder_pid" ] && [ "$child" = "$holder_pid" ]; then
      continue
    fi
    heavy_signal_tree "$child_sig" "$child" 0 1
  done
  trap - EXIT INT TERM
  if [[ "$self" =~ ^[0-9]+$ ]] && [ "$((10#$self))" -gt 0 ]; then
    kill -s "$sig" "$self"
  fi
}

heavy_flush_subshell_traps() {
  local sig
  if [ "${BASH_SUBSHELL:-0}" -eq 0 ]; then
    return 0
  fi
  # Bash 4+ reports the parent shell's caught traps from `trap -p` inside a
  # subshell until the first trap modification in that subshell flushes them.
  # Resetting a signal that is already unset triggers that flush with no side
  # effect while preserving every locally installed subshell trap (even when
  # identical to the parent's) and every inherited SIG_IGN disposition.
  for sig in USR2 USR1 WINCH CONT HUP QUIT ALRM XCPU XFSZ VTALRM PROF URG TTIN TTOU TSTP CHLD TERM INT EXIT; do
    if trap -p "$sig" >/dev/null 2>&1 && [ -z "$(trap -p "$sig" 2>/dev/null || true)" ]; then
      if trap - "$sig" 2>/dev/null; then
        return 0
      fi
    fi
  done
}

heavy_arm_traps() {
  heavy_flush_subshell_traps
  HEAVY_SAVED_EXIT=$(trap -p EXIT || true)
  HEAVY_SAVED_INT=$(trap -p INT || true)
  HEAVY_SAVED_TERM=$(trap -p TERM || true)
  trap 'heavy_finish_exit' EXIT
  trap 'heavy_finish_signal INT' INT
  trap 'heavy_finish_signal TERM' TERM
}

heavy_disarm_traps() {
  trap - EXIT INT TERM
  if [ -n "${HEAVY_SAVED_EXIT:-}" ]; then
    eval "$HEAVY_SAVED_EXIT"
  fi
  if [ -n "${HEAVY_SAVED_INT:-}" ]; then
    eval "$HEAVY_SAVED_INT"
  fi
  if [ -n "${HEAVY_SAVED_TERM:-}" ]; then
    eval "$HEAVY_SAVED_TERM"
  fi
  HEAVY_SAVED_EXIT=""
  HEAVY_SAVED_INT=""
  HEAVY_SAVED_TERM=""
}

heavy_issue() {
  local class="$1"
  local self_pid="$2"
  local qdir="$HEAVY_LOCK_DIR/${class}.q"
  local seqfile="$HEAVY_LOCK_DIR/${class}.seq"
  local issue="$HEAVY_LOCK_DIR/${class}.issue.lock"
  if ! [[ "$self_pid" =~ ^[0-9]+$ ]] || [ "$((10#$self_pid))" -le 0 ]; then
    echo "heavy-lock: invalid pid: $self_pid" >&2
    return 1
  fi
  heavy_verify_dir "$HEAVY_LOCK_DIR" || return 1
  heavy_verify_dir "$qdir" || return 1
  if [ -L "$seqfile" ]; then
    echo "heavy-lock: refusing symlink sequence file: $seqfile" >&2
    return 1
  fi
  heavy_with_lock block "$issue" bash -c '
    set -euo pipefail
    umask 077
    seqfile="$1"
    qdir="$2"
    pid="$3"
    if [ -L "$seqfile" ]; then
      echo "heavy-lock: refusing symlink sequence file: $seqfile" >&2
      exit 1
    fi
    n=0
    if [ -f "$seqfile" ]; then
      n=$(tr -cd "0-9" < "$seqfile" || true)
    fi
    if ! [[ "$n" =~ ^[0-9]+$ ]]; then
      n=0
    fi
    n=$((10#$n + 1))
    tmp=$(mktemp "${seqfile}.XXXXXX")
    printf "%s\n" "$n" > "$tmp"
    mv -f "$tmp" "$seqfile"
    name=$(printf "%020d" "$n")
    ttmp=$(mktemp "${qdir}/.ticket.XXXXXX")
    printf "%s %s\n" "$pid" "$(date +%s)" > "$ttmp"
    mv -f "$ttmp" "$qdir/${name}.ticket"
    printf "%s\n" "$n"
  ' _ "$seqfile" "$qdir" "$self_pid"
}

# 0 when the ticket must be removed: empty/malformed PID, dead PID, zombie,
# malformed epoch, or a reused PID whose process started after the ticket was
# written.
heavy_pid_dead() {
  local pid="$1" epoch="$2" state etime es now age
  if ! [[ "$pid" =~ ^[0-9]+$ ]] || [ "$((10#$pid))" -le 0 ]; then
    return 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  state=$(ps -o stat= -p "$pid" 2>/dev/null | tr -d '[:space:]' || true)
  case "$state" in
    Z*) return 0 ;;
  esac
  if [ -z "$epoch" ]; then
    return 1
  fi
  if ! [[ "$epoch" =~ ^[0-9]+$ ]]; then
    return 0
  fi
  etime=$(ps -o etime= -p "$pid" 2>/dev/null | tr -d '[:space:]' || true)
  if [ -z "$etime" ]; then
    return 1
  fi
  es=$(etime_to_seconds "$etime") || return 1
  [[ "$es" =~ ^[0-9]+$ ]] || return 1
  now=$(date +%s)
  [[ "$now" =~ ^[0-9]+$ ]] || return 1
  age=$((10#$now - 10#$epoch))
  if [ "$age" -gt 3 ] && [ "$es" -lt $((age - 3)) ]; then
    return 0
  fi
  return 1
}

heavy_sweep() {
  local class="$1"
  local dir="$HEAVY_LOCK_DIR/${class}.q"
  local f base stem pid epoch
  [ -d "$dir" ] && [ ! -L "$dir" ] || return 0
  for f in "$dir"/*.ticket; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    if [ -L "$f" ]; then
      rm -f "$f"
      continue
    fi
    base=$(basename "$f")
    stem="${base%.ticket}"
    if ! [[ "$stem" =~ ^[0-9]+$ ]] || [ ! -f "$f" ] || [ ! -O "$f" ]; then
      rm -f "$f"
      continue
    fi
    pid=""
    epoch=""
    read -r pid epoch _ < "$f" || true
    if heavy_pid_dead "$pid" "$epoch"; then
      rm -f "$f"
    fi
  done
}

heavy_ahead() {
  local class="$1" myseq="$2"
  local dir="$HEAVY_LOCK_DIR/${class}.q"
  local ahead=0 f base stem seq
  if ! [[ "$myseq" =~ ^[0-9]+$ ]]; then
    echo "heavy-lock: invalid sequence number: $myseq" >&2
    return 1
  fi
  heavy_sweep "$class"
  [ -d "$dir" ] && [ ! -L "$dir" ] || { echo 0; return 0; }
  for f in "$dir"/*.ticket; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    base=$(basename "$f")
    stem="${base%.ticket}"
    [[ "$stem" =~ ^[0-9]+$ ]] || continue
    seq=$((10#$stem))
    if [ "$seq" -lt "$((10#$myseq))" ]; then
      ahead=$((ahead + 1))
    fi
  done
  echo "$ahead"
}

# Run the command inside one slot. Sets HEAVY_SLOT_RAN=1 when the wrapped
# command actually started so run_heavy returns its exact exit status
# (including 75) without retrying. When HEAVY_SLOT_RAN=0, returns 75 only on
# lock contention and propagates non-75 pre-start backend errors (e.g. EACCES,
# ELOOP) so run_heavy fails closed instead of retrying indefinitely.
heavy_run_in_slot() {
  local slotfile="$1"
  local marker hold_msg slot_status=0 had_m=0 holder_pid self_pid
  local wait_err="" retry_status=0
  shift
  hold_msg="$1"
  shift
  HEAVY_SLOT_RAN=0
  heavy_check_lockfile "$slotfile" || return 1
  marker=$(umask 077 && mktemp "${HEAVY_LOCK_DIR}/ran.XXXXXX")
  : > "$marker"
  HEAVY_MARKER="$marker"
  # Keep the async lock holder in the caller's foreground process group
  # (temporarily disabling monitor mode across the fork and passing <&0) so
  # controlling TTYs with `stty tostop` or TTY reads never stop on
  # SIGTTOU/SIGTTIN, while `wait` remains interruptible on SIGTERM/SIGINT.
  case "$-" in
    *m*)
      had_m=1
      set +m 2>/dev/null || true
      ;;
  esac
  heavy_with_lock --exec try "$slotfile" bash -c '
    printf 1 > "$1"
    shift
    printf "%s\n" "$1" >&2
    shift
    [ "$#" -gt 0 ] || exit 1
    case "$(builtin type -t -- "$1" 2>/dev/null || true)" in
      builtin|function)
        "$@"
        ;;
      *)
        exec -- "$@"
        ;;
    esac
  ' _ "$marker" "$hold_msg" "$@" <&0 &
  holder_pid=$!
  if [ "$had_m" = 1 ]; then
    set -m 2>/dev/null || true
  fi
  HEAVY_HOLDER_PID="$holder_pid"
  # `||` keeps a non-zero status under set -e. A bare assignment from $? after
  # `if` is wrong on bash 3.2: a failed if with no else reports status 0.
  # Retry wait if an unrelated caller-trapped signal (e.g. USR1, HUP, WINCH,
  # CHLD) interrupts wait. If holder_pid exited while the trap ran, Bash may
  # have reaped it into its internal bgpids table before kill -0 runs, so run
  # a non-blocking confirmation wait capturing stderr; "not a child" writes to
  # stderr with status 127, whereas an actual child exit 127 writes nothing.
  self_pid="${HEAVY_SELF:-${BASHPID:-$$}}"
  while :; do
    slot_status=0
    wait "$holder_pid" || slot_status=$?
    if [ "$slot_status" -le 128 ]; then
      break
    fi
    if kill -0 "$holder_pid" 2>/dev/null \
      && [ "$(ps -o ppid= -p "$holder_pid" 2>/dev/null | tr -cd '0-9')" = "$self_pid" ]; then
      continue
    fi
    wait_err="$(umask 077 && mktemp "${HEAVY_LOCK_DIR}/werr.XXXXXX")"
    HEAVY_WAIT_ERR="$wait_err"
    retry_status=0
    : >| "$wait_err"
    wait "$holder_pid" 2>"$wait_err" || retry_status=$?
    if [ "$retry_status" -ne 127 ] || [ ! -s "$wait_err" ]; then
      slot_status="$retry_status"
    fi
    break
  done
  HEAVY_HOLDER_PID=""
  if [ -n "$wait_err" ]; then
    rm -f "$wait_err"
    HEAVY_WAIT_ERR=""
  fi
  if [ -s "$marker" ]; then
    HEAVY_SLOT_RAN=1
    rm -f "$marker"
    HEAVY_MARKER=""
    return "$slot_status"
  fi
  rm -f "$marker"
  HEAVY_MARKER=""
  if [ "$slot_status" -eq 75 ]; then
    return 75
  fi
  if [ "$slot_status" -eq 0 ]; then
    return 1
  fi
  return "$slot_status"
}

# run_heavy [--shell-waits-for-child] CLASS COMMAND [ARG...]
# Use the flag for a wrapper shell that never forwards cancellation itself.
# The lock wrapper then signals the shell and its direct child commands. Otherwise
# leave delivery to the task so its child can finish a slow shutdown.
run_heavy() {
  local heavy_shell_waits_for_child=0
  if [ "${1:-}" = --shell-waits-for-child ]; then
    heavy_shell_waits_for_child=1
    shift
  fi
  local class="$1"
  shift
  local slots seq ahead last i st
  local self_pid pidfile
  slots=$(heavy_slots "$class") || return 1
  heavy_disk_ok "$class" || return 1
  heavy_verify_dir "$HEAVY_LOCK_DIR" || return 1
  HEAVY_TICKET=""
  # heavy_issue runs inside a command substitution, and that subshell exits
  # as soon as the ticket number is printed. Record this shell, not that
  # subshell. $$ is the outermost shell even inside a background job, and
  # bash 3.2 has no BASHPID, so a direct child reports this process.
  if [ -n "${BASHPID:-}" ]; then
    self_pid="$BASHPID"
  else
    pidfile="$(umask 077 && mktemp "${HEAVY_LOCK_DIR}/self.XXXXXX")"
    sh -c 'echo $PPID' >| "$pidfile"
    self_pid="$(tr -cd '0-9' < "$pidfile")"
    rm -f "$pidfile"
  fi
  if ! [[ "$self_pid" =~ ^[0-9]+$ ]] || [ "$((10#$self_pid))" -le 0 ]; then
    echo "heavy-lock: could not read own pid" >&2
    return 1
  fi
  HEAVY_SELF=$self_pid
  if [ "${HEAVY_LOCK_BACKEND:-auto}" = auto ]; then
    heavy_flock_supported "$HEAVY_LOCK_DIR/${class}.issue.lock" || true
  fi
  seq=$(heavy_issue "$class" "$self_pid") || return 1
  if ! [[ "$seq" =~ ^[0-9]+$ ]]; then
    echo "heavy-lock: could not take a ${class} ticket" >&2
    return 1
  fi
  HEAVY_TICKET="$HEAVY_LOCK_DIR/${class}.q/$(printf '%020d' "$seq").ticket"
  heavy_arm_traps
  last=""
  while true; do
    ahead=$(heavy_ahead "$class" "$seq") || {
      heavy_release
      heavy_disarm_traps
      return 1
    }
    if [ "$ahead" -lt "$slots" ]; then
      break
    fi
    if [ "$ahead" != "$last" ]; then
      echo "heavy-lock: waiting class=${class} ticket=${seq} ahead=${ahead} slots=${slots}" >&2
      last=$ahead
    fi
    sleep 0.25
  done
  # The wait can be long; recheck just before the slot is taken.
  if ! heavy_disk_ok "$class"; then
    heavy_release
    heavy_disarm_traps
    return 1
  fi
  while true; do
    i=1
    while [ "$i" -le "$slots" ]; do
      st=0
      HEAVY_SLOT_RAN=0
      heavy_run_in_slot "$HEAVY_LOCK_DIR/${class}.${i}.lock" \
        "heavy-lock: hold class=${class} slot=${i} ticket=${seq}" \
        "$@" || st=$?
      if [ "$HEAVY_SLOT_RAN" -eq 1 ]; then
        heavy_release
        heavy_disarm_traps
        return "$st"
      fi
      if [ "$st" -ne 75 ]; then
        heavy_release
        heavy_disarm_traps
        return "$st"
      fi
      i=$((i + 1))
    done
    sleep 0.2
  done
}
