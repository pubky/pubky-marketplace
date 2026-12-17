#!/usr/bin/env bash
# Proves queue tickets disappear on INT/TERM, active holders cancel promptly on
# direct SIGTERM, and dead PIDs cannot block the next waiter. Portable across
# Linux (flock) and macOS (python3 fcntl.flock).
set -euo pipefail
# Background jobs ignore SIGINT unless job control is on. The real gate is
# foreground and does receive Ctrl-C. Monitor mode gives each job its own
# process group so the signals under test are delivered.
set -m

DIR="$(cd "$(dirname "$0")" && pwd)"
export HEAVY_LOCK_DIR
HEAVY_LOCK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/heavy-lock-test.XXXXXX")"
# shellcheck source=heavy-lock.sh
source "$DIR/heavy-lock.sh"

HAS_COMPAT_FLOCK=0
if heavy_flock_supported "$HEAVY_LOCK_DIR/test-probe.lock"; then
  HAS_COMPAT_FLOCK=1
fi

# Explicitly reset SIGPIPE to SIG_DFL before exec'ing the test command so
# default/caught SIGPIPE cases stay deterministic even when the test runner
# starts with SIGPIPE=SIG_IGN (such as GitHub Actions / Node job runners).
# Falls back from python3 to perl on flock-only hosts without Python.
run_with_sigpipe_dfl() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c '
import os, signal, sys
if hasattr(signal, "SIGPIPE"):
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
os.execvp(sys.argv[1], sys.argv[1:])
' "$@"
  elif command -v perl >/dev/null 2>&1; then
    perl -e '$SIG{PIPE} = "DEFAULT"; exec { $ARGV[0] } @ARGV; exit 127' -- "$@"
  else
    "$@"
  fi
}

# Returns 0 when run_with_sigpipe_dfl delivers SIG_DFL for SIGPIPE (either
# python3/perl can reset it, or SIGPIPE is already deliverable).
can_test_sigpipe_dfl() {
  local st=0
  run_with_sigpipe_dfl "${BASH:-bash}" -c 'kill -s PIPE "$$"; exit 0' >/dev/null 2>&1 || st=$?
  [ "$st" -eq 141 ]
}

pids=""
bg_pids=""
trial_pid=""
trial_child_pids=""
track() { pids="$pids $1"; }
track_pid_only() { bg_pids="$bg_pids $1"; }

reset_lock_dir() {
  rm -rf "$HEAVY_LOCK_DIR"
  (umask 077 && mkdir -p "$HEAVY_LOCK_DIR")
}

cleanup() {
  local p
  # Never let a forked subshell remove the shared test fixture directory.
  if [ "${BASH_SUBSHELL:-0}" -ne 0 ]; then
    return 0
  fi
  if [ -n "${BASHPID:-}" ] && [ "$BASHPID" != "$$" ]; then
    return 0
  fi
  for p in $pids; do
    kill -9 -- "-$p" 2>/dev/null || true
    kill -9 "$p" 2>/dev/null || true
  done
  for p in $bg_pids; do
    kill -9 "$p" 2>/dev/null || true
  done
  if [ -n "$trial_pid" ]; then
    kill -9 -- "-$trial_pid" 2>/dev/null || true
    kill -9 "$trial_pid" 2>/dev/null || true
  fi
  for p in $trial_child_pids; do
    kill -9 "$p" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  rm -rf "$HEAVY_LOCK_DIR"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

process_gone() {
  local pid="$1" state
  if ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  state=$(ps -o stat= -p "$pid" 2>/dev/null | tr -d '[:space:]' || true)
  case "$state" in
    Z*) return 0 ;;
  esac
  return 1
}

ticket_for() {
  local pid="$1" f pid2 epoch
  for f in "$HEAVY_LOCK_DIR"/vrt.q/*.ticket; do
    [ -e "$f" ] || continue
    pid2=""
    epoch=""
    read -r pid2 epoch < "$f" || true
    if [ "$pid2" = "$pid" ]; then
      printf '%s\n' "$f"
      return 0
    fi
  done
  return 1
}

wait_for() {
  local file="$1" needle="$2" i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do
    if [ -f "$file" ] && grep -q "$needle" "$file"; then
      return 0
    fi
    sleep 0.2
  done
  return 1
}

echo "test: command status is preserved"
set +e
run_heavy node bash -c 'exit 3'
st=$?
set -e
[ "$st" = 3 ] || fail "exit status $st"

echo "test: previous EXIT trap is restored"
restored="$(
  HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" bash -c '
    source "$1"
    trap "echo ORIGINAL" EXIT
    run_heavy node true
    trap -p EXIT
  ' _ "$DIR/heavy-lock.sh"
)"
printf '%s\n' "$restored" | grep -q ORIGINAL || fail "EXIT trap was not restored: $restored"

# One VRT slot. The holder occupies it. Two waiters queue. Killing the first
# must drop its ticket, and the second must run once the holder finishes.
interrupt_and_proceed() {
  local sig="$1" label="$2"
  local logdir holder w1 w2 t1 deadline
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  run_heavy vrt bash -c 'printf hold > "$1"; sleep 6' _ "$logdir/holder" \
    >"$logdir/holder.out" 2>"$logdir/holder.err" &
  holder=$!
  track "$holder"
  wait_for "$logdir/holder" hold || fail "$label: holder did not start"

  run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/w1" \
    >"$logdir/w1.out" 2>"$logdir/w1.err" &
  w1=$!
  track "$w1"
  run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/w2" \
    >"$logdir/w2.out" 2>"$logdir/w2.err" &
  w2=$!
  track "$w2"
  wait_for "$logdir/w1.err" waiting || fail "$label: w1 did not wait"
  wait_for "$logdir/w2.err" waiting || fail "$label: w2 did not wait"
  t1="$(ticket_for "$w1")" || fail "$label: w1 has no ticket"

  # Signal the job's process group, as Ctrl-C does for a foreground gate.
  kill -s "$sig" -- "-$w1" 2>/dev/null || kill -s "$sig" "$w1" || true
  deadline=$(( $(date +%s) + 3 ))
  while [ -e "$t1" ]; do
    [ "$(date +%s)" -gt "$deadline" ] && fail "$label: ticket remained after $sig"
    sleep 0.1
  done
  deadline=$(( $(date +%s) + 3 ))
  while ! process_gone "$w1"; do
    [ "$(date +%s)" -gt "$deadline" ] && fail "$label: waiter still alive after $sig"
    sleep 0.1
  done
  if [ -f "$logdir/w2" ]; then
    fail "$label: next gate ran while the slot was still held"
  fi

  deadline=$(( $(date +%s) + 12 ))
  while [ ! -f "$logdir/w2" ]; do
    [ "$(date +%s)" -gt "$deadline" ] && fail "$label: next gate did not proceed"
    sleep 0.2
  done
  wait "$holder" || fail "$label: holder failed"
  wait "$w2" || fail "$label: next gate failed"
  wait "$w1" 2>/dev/null || true
  echo "$label ok"
}

echo "test: SIGINT drops the waiting ticket and the next gate proceeds"
interrupt_and_proceed INT "SIGINT"

echo "test: SIGTERM drops the waiting ticket and the next gate proceeds"
interrupt_and_proceed TERM "SIGTERM"

# Active-holder direct-TERM regression: sending SIGTERM directly to the
# run_heavy shell PID (not its process group) must immediately cancel the
# active lock holder and payload subtree, remove its ticket, prevent the
# payload from completing, and release the slot for a queued waiter.
active_holder_direct_term() {
  local backend="$1"
  local logdir holder next payload_pid t0 t1 elapsed st deadline
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      source "$1"
      run_heavy vrt bash -c '\''
        printf "%s\n" "$$" > "$1"
        printf hold > "$2"
        sleep 6
        printf completed > "$3"
      '\'' _ "$2" "$3" "$4"
    ' _ "$DIR/heavy-lock.sh" "$logdir/payload.pid" "$logdir/started" "$logdir/completed" \
    >"$logdir/holder.out" 2>"$logdir/holder.err" &
  holder=$!
  track "$holder"
  wait_for "$logdir/started" hold || fail "direct-TERM ($backend): holder did not start"
  payload_pid="$(tr -cd '0-9' < "$logdir/payload.pid")"
  [ -n "$payload_pid" ] || fail "direct-TERM ($backend): missing payload pid"

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/next" \
    >"$logdir/next.out" 2>"$logdir/next.err" &
  next=$!
  track "$next"
  wait_for "$logdir/next.err" waiting || fail "direct-TERM ($backend): waiter did not queue"

  # Signal ONLY the run_heavy shell PID, never its process group.
  t0=$(date +%s)
  kill -s TERM "$holder" || true
  set +e
  wait "$holder"
  st=$?
  set -e
  t1=$(date +%s)
  elapsed=$((t1 - t0))
  [ "$st" -eq 143 ] || fail "direct-TERM ($backend): expected exit 143, got $st"
  [ "$elapsed" -le 3 ] || fail "direct-TERM ($backend): holder took ${elapsed}s to exit (deferred trap)"

  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$payload_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] && fail "direct-TERM ($backend): payload $payload_pid still alive"
    sleep 0.1
  done
  [ ! -e "$logdir/completed" ] || fail "direct-TERM ($backend): payload wrote completion marker"

  deadline=$(( $(date +%s) + 3 ))
  while [ ! -f "$logdir/next" ]; do
    [ "$(date +%s)" -gt "$deadline" ] && fail "direct-TERM ($backend): next waiter did not acquire released slot"
    sleep 0.1
  done
  wait "$next" || fail "direct-TERM ($backend): next waiter failed"
  ls "$HEAVY_LOCK_DIR"/ran.* >/dev/null 2>&1 && fail "direct-TERM ($backend): ran.* marker left behind"
  echo "direct-TERM ($backend) ok"
}

echo "test: direct SIGTERM to active holder cancels payload and releases slot"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  active_holder_direct_term flock
fi
if command -v python3 >/dev/null 2>&1; then
  active_holder_direct_term python3
fi

pty_controlling_tty_test() {
  local backend="$1"
  local logdir
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    python3 - "$DIR/heavy-lock.sh" "$HEAVY_LOCK_DIR" "$logdir" "$backend" <<'PY'
import errno
import fcntl
import glob
import os
import pty
import select
import signal
import subprocess
import sys
import termios
import time

script, lock_dir, logdir, backend = sys.argv[1:5]

def spawn_in_pty(cmd):
    master, slave = pty.openpty()
    def make_ctty():
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    proc = subprocess.Popen(
        cmd,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        close_fds=True,
        preexec_fn=make_ctty,
    )
    os.close(slave)
    return proc, master

def drain_available(fd):
    chunks = []
    while True:
        r, _, _ = select.select([fd], [], [], 0.02)
        if not r:
            break
        try:
            data = os.read(fd, 4096)
        except OSError as exc:
            if exc.errno in (errno.EIO, errno.EBADF):
                break
            raise
        if not data:
            break
        chunks.append(data)
    return b"".join(chunks)

def pid_gone(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        return False
    out = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    return (not out) or out.startswith("Z")

# 1. stty tostop stderr/stdout write + TTY read must not stop on SIGTTOU/SIGTTIN.
proc, master = spawn_in_pty([
    "bash", "-c",
    """set -euo pipefail
stty tostop
source "$1"
run_heavy node bash -c 'IFS= read -r line; printf "PTY_GOT:%s\n" "$line"'
""",
    "_", script,
])
buf = bytearray()
sent = False
deadline = time.monotonic() + 5.0
try:
    while time.monotonic() < deadline:
        buf.extend(drain_available(master))
        if not sent and b"heavy-lock: hold" in buf:
            os.write(master, b"hello\n")
            sent = True
        if proc.poll() is not None:
            buf.extend(drain_available(master))
            break
        time.sleep(0.05)
    if proc.poll() is None:
        os.kill(proc.pid, signal.SIGKILL)
        proc.wait()
        raise SystemExit(
            f"PTY ({backend}) stty tostop/read hung (SIGTTOU/SIGTTIN?): {buf!r}"
        )
    if proc.returncode != 0 or b"PTY_GOT:hello" not in buf:
        raise SystemExit(
            f"PTY ({backend}) stty tostop/read failed rc={proc.returncode}: {buf!r}"
        )
finally:
    os.close(master)

# 2. Direct SIGTERM and SIGINT on a controlling PTY with stty tostop cancel
# promptly (<2s), kill payload, leave no completion marker or ran.* leak.
for sig, expected_codes, label in [
    (signal.SIGTERM, (-signal.SIGTERM, 143), "SIGTERM"),
    (signal.SIGINT, (-signal.SIGINT, 130), "SIGINT"),
]:
    pid_file = os.path.join(logdir, f"pty-{label}.pid")
    started_file = os.path.join(logdir, f"pty-{label}.started")
    done_file = os.path.join(logdir, f"pty-{label}.completed")
    for path in (pid_file, started_file, done_file):
        if os.path.exists(path):
            os.unlink(path)

    proc, master = spawn_in_pty([
        "bash", "-c",
        """set -euo pipefail
stty tostop
source "$1"
run_heavy vrt bash -c 'printf "%s\n" "$$" > "$1"; printf hold > "$2"; sleep 6; printf completed > "$3"' _ "$2" "$3" "$4"
""",
        "_", script, pid_file, started_file, done_file,
    ])
    try:
        wait_deadline = time.monotonic() + 5.0
        while time.monotonic() < wait_deadline:
            drain_available(master)
            if os.path.exists(started_file) and os.path.getsize(started_file) > 0:
                break
            if proc.poll() is not None:
                raise SystemExit(
                    f"PTY ({backend}) {label}: holder exited early rc={proc.returncode}"
                )
            time.sleep(0.05)
        else:
            os.kill(proc.pid, signal.SIGKILL)
            proc.wait()
            raise SystemExit(f"PTY ({backend}) {label}: holder did not start")

        payload_pid = int(open(pid_file).read().strip())
        t0 = time.monotonic()
        os.kill(proc.pid, sig)
        while time.monotonic() - t0 < 2.0:
            drain_available(master)
            if proc.poll() is not None:
                break
            time.sleep(0.05)
        elapsed = time.monotonic() - t0
        if proc.poll() is None:
            os.kill(proc.pid, signal.SIGKILL)
            proc.wait()
            raise SystemExit(
                f"PTY ({backend}) {label}: holder hung past 2s ({elapsed:.2f}s)"
            )
        if proc.returncode not in expected_codes:
            raise SystemExit(
                f"PTY ({backend}) {label}: expected rc in {expected_codes}, got {proc.returncode}"
            )
        if elapsed >= 2.0:
            raise SystemExit(f"PTY ({backend}) {label}: took {elapsed:.2f}s (>=2s)")

        kill_deadline = time.monotonic() + 2.0
        while not pid_gone(payload_pid):
            if time.monotonic() > kill_deadline:
                raise SystemExit(
                    f"PTY ({backend}) {label}: payload {payload_pid} still alive"
                )
            time.sleep(0.05)
        if os.path.exists(done_file):
            raise SystemExit(
                f"PTY ({backend}) {label}: payload wrote completion marker"
            )
        leaked = glob.glob(os.path.join(lock_dir, "ran.*"))
        if leaked:
            raise SystemExit(f"PTY ({backend}) {label}: leaked marker(s) {leaked}")
    finally:
        os.close(master)
PY
  echo "controlling-PTY ($backend) ok"
}

echo "test: controlling PTY with stty tostop, TTY read, and direct SIGTERM/SIGINT"
if command -v python3 >/dev/null 2>&1; then
  if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
    pty_controlling_tty_test flock
  fi
  pty_controlling_tty_test python3
fi

# Background grandchild regression: releasing the slot must happen as soon as
# the direct foreground command exits, even while a background child remains
# alive. Neither flock (--close) nor python3 (O_CLOEXEC + close_fds) may pass
# the lock descriptor to descendants.
background_grandchild_releases_slot() {
  local backend="$1"
  local logdir sleeper_pid elapsed_ms deadline t0 t1 elapsed
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node bash -c '
      sleep 5 >/dev/null 2>&1 &
      printf "%s\n" "$!" > "$1"
    ' _ "$logdir/sleeper.pid" \
    >"$logdir/first.out" 2>"$logdir/first.err"

  sleeper_pid="$(tr -cd '0-9' < "$logdir/sleeper.pid")"
  [ -n "$sleeper_pid" ] || fail "bg-grandchild ($backend): missing sleeper pid"
  track_pid_only "$sleeper_pid"
  if process_gone "$sleeper_pid"; then
    fail "bg-grandchild ($backend): background sleeper $sleeper_pid exited too early"
  fi

  if command -v python3 >/dev/null 2>&1; then
    elapsed_ms="$(
      HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
        python3 - "$DIR/heavy-lock.sh" "$logdir/second" <<'PY'
import subprocess, sys, time
script, out_path = sys.argv[1], sys.argv[2]
t0 = time.monotonic()
res = subprocess.run(
    [
        "bash",
        "-c",
        """source "$1"; run_heavy node bash -c 'printf ran > "$1"' _ "$2" """,
        "_",
        script,
        out_path,
    ],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    check=False,
)
elapsed_ms = int((time.monotonic() - t0) * 1000)
if res.returncode != 0:
    sys.stderr.write(f"second run_heavy failed rc={res.returncode}: {res.stderr}\n")
    sys.exit(res.returncode)
print(elapsed_ms)
PY
    )" || fail "bg-grandchild ($backend): second run_heavy failed"
    [ "$elapsed_ms" -lt 2000 ] \
      || fail "bg-grandchild ($backend): second run_heavy waited ${elapsed_ms}ms (>=2000ms) for background sleeper"
  else
    t0=$(date +%s)
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      run_heavy node bash -c 'printf ran > "$1"' _ "$logdir/second" \
      >"$logdir/second.out" 2>"$logdir/second.err"
    t1=$(date +%s)
    elapsed=$((t1 - t0))
    [ "$elapsed" -lt 2 ] \
      || fail "bg-grandchild ($backend): second run_heavy waited ${elapsed}s (>=2s) for background sleeper"
  fi

  [ -f "$logdir/second" ] || fail "bg-grandchild ($backend): second command did not run"
  if process_gone "$sleeper_pid"; then
    fail "bg-grandchild ($backend): background sleeper $sleeper_pid exited before assertion"
  fi

  kill "$sleeper_pid" 2>/dev/null || true
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$sleeper_pid"; do
    if [ "$(date +%s)" -gt "$deadline" ]; then
      kill -9 "$sleeper_pid" 2>/dev/null || true
      break
    fi
    sleep 0.05
  done
  echo "bg-grandchild ($backend) ok"
}

echo "test: slot releases immediately when foreground command leaves background sleeper"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  background_grandchild_releases_slot flock
fi
if command -v python3 >/dev/null 2>&1; then
  background_grandchild_releases_slot python3
fi

if command -v python3 >/dev/null 2>&1; then
  echo "test: python3 supervisor propagates 127, 126, and 128+signal exit codes"
  reset_lock_dir
  nonexec="$HEAVY_LOCK_DIR/nonexec"
  printf '#!/bin/sh\nexit 0\n' > "$nonexec"
  chmod 600 "$nonexec"

  set +e
  HEAVY_LOCK_BACKEND=python3 heavy_with_lock try "$HEAVY_LOCK_DIR/supervisor.lock" \
    "$HEAVY_LOCK_DIR/no-such-binary-heavy-lock"
  st=$?
  set -e
  [ "$st" = 127 ] || fail "python3 supervisor ENOENT: expected 127, got $st"

  set +e
  HEAVY_LOCK_BACKEND=python3 heavy_with_lock try "$HEAVY_LOCK_DIR/supervisor.lock" "$nonexec"
  st=$?
  set -e
  [ "$st" = 126 ] || fail "python3 supervisor EACCES: expected 126, got $st"

  set +e
  HEAVY_LOCK_BACKEND=python3 heavy_with_lock try "$HEAVY_LOCK_DIR/supervisor.lock" \
    bash -c 'kill -s TERM "$$"'
  st=$?
  set -e
  [ "$st" = 143 ] || fail "python3 supervisor signal exit: expected 143, got $st"
  echo "python3 supervisor exit codes ok"
fi

# Inherited descriptor regression: caller-passed FDs (such as FD 3 or a make
# jobserver pipe) must remain open in the wrapped command under both flock
# (--close) and python3 (O_CLOEXEC + close_fds=False), while the lock FD stays
# private to the supervisor and is never inherited by background descendants.
inherited_fd_preserved() {
  local backend="$1"
  local logdir fd_out sleeper_pid elapsed_ms deadline t0 t1 elapsed
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")
  fd_out="$logdir/fd3.out"

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node bash -c '
      printf inherited-ok >&3
      sleep 5 </dev/null >/dev/null 2>&1 3>&- &
      printf "%s\n" "$!" > "$1"
    ' _ "$logdir/sleeper.pid" 3>"$fd_out" \
    >"$logdir/first.out" 2>"$logdir/first.err" \
    || fail "inherited-fd ($backend): run_heavy failed: $(cat "$logdir/first.err")"

  [ "$(cat "$fd_out")" = "inherited-ok" ] \
    || fail "inherited-fd ($backend): expected inherited-ok on FD 3, got '$(cat "$fd_out")'"

  sleeper_pid="$(tr -cd '0-9' < "$logdir/sleeper.pid")"
  [ -n "$sleeper_pid" ] || fail "inherited-fd ($backend): missing sleeper pid"
  trial_child_pids="$sleeper_pid"
  if process_gone "$sleeper_pid"; then
    fail "inherited-fd ($backend): background sleeper $sleeper_pid exited too early"
  fi

  if command -v python3 >/dev/null 2>&1; then
    elapsed_ms="$(
      HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
        python3 - "$DIR/heavy-lock.sh" "$logdir/second" <<'PY'
import subprocess, sys, time
script, out_path = sys.argv[1], sys.argv[2]
t0 = time.monotonic()
res = subprocess.run(
    [
        "bash",
        "-c",
        """source "$1"; run_heavy node bash -c 'printf ran > "$1"' _ "$2" """,
        "_",
        script,
        out_path,
    ],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    check=False,
)
elapsed_ms = int((time.monotonic() - t0) * 1000)
if res.returncode != 0:
    sys.stderr.write(f"second run_heavy failed rc={res.returncode}: {res.stderr}\n")
    sys.exit(res.returncode)
print(elapsed_ms)
PY
    )" || fail "inherited-fd ($backend): second run_heavy failed"
    [ "$elapsed_ms" -lt 2000 ] \
      || fail "inherited-fd ($backend): second run_heavy waited ${elapsed_ms}ms (>=2000ms) for background sleeper"
  else
    t0=$(date +%s)
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      run_heavy node bash -c 'printf ran > "$1"' _ "$logdir/second" \
      >"$logdir/second.out" 2>"$logdir/second.err"
    t1=$(date +%s)
    elapsed=$((t1 - t0))
    [ "$elapsed" -lt 2 ] \
      || fail "inherited-fd ($backend): second run_heavy waited ${elapsed}s (>=2s) for background sleeper"
  fi

  [ -f "$logdir/second" ] || fail "inherited-fd ($backend): second command did not run"
  if process_gone "$sleeper_pid"; then
    fail "inherited-fd ($backend): background sleeper $sleeper_pid exited before assertion"
  fi

  kill "$sleeper_pid" 2>/dev/null || true
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$sleeper_pid"; do
    if [ "$(date +%s)" -gt "$deadline" ]; then
      kill -9 "$sleeper_pid" 2>/dev/null || true
      break
    fi
    sleep 0.05
  done
  trial_child_pids=""
  echo "inherited-fd ($backend) ok"
}

echo "test: caller-passed FD 3 is preserved while lock FD stays closed in descendants"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  inherited_fd_preserved flock
fi
if command -v python3 >/dev/null 2>&1; then
  inherited_fd_preserved python3
fi

# SIG_IGN parity regression: ignored signals (trap "" INT) must stay SIG_IGN
# across execve under both flock and python3 backends.
sig_ign_preserved() {
  local backend="$1"
  local logdir lockf out
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")
  lockf="$HEAVY_LOCK_DIR/sigign.lock"
  out="$logdir/survived"

  HEAVY_LOCK_BACKEND="$backend" bash -c '
    source "$1"
    trap "" INT
    heavy_with_lock try "$2" bash -c '\''
      kill -s INT "$$"
      printf survived > "$1"
    '\'' _ "$3"
  ' _ "$DIR/heavy-lock.sh" "$lockf" "$out" \
    >"$logdir/out" 2>"$logdir/err" \
    || fail "sig-ign ($backend): command failed under trap \"\" INT: $(cat "$logdir/err")"
  [ -s "$out" ] && [ "$(cat "$out")" = "survived" ] \
    || fail "sig-ign ($backend): SIG_IGN was not preserved across exec"
  echo "sig-ign ($backend) ok"
}

echo "test: SIG_IGN (trap \"\" INT) is preserved under flock and python3"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  sig_ign_preserved flock
fi
if command -v python3 >/dev/null 2>&1; then
  sig_ign_preserved python3
fi

# Cancellation no-continuation regression: snapshot descendants and signal
# parents before children so a waiting shell cannot wake from a terminated
# foreground pipeline child and run the next command in its payload. Uses a
# two-child pipeline (sleep 10 | cat) so any regression back to child-before-
# parent signaling fails deterministically on Linux as well as macOS.
all_pids_gone() {
  local p
  for p in "$@"; do
    if ! process_gone "$p"; then
      return 1
    fi
  done
  return 0
}

cancel_wrapper_no_continuation() {
  local backend="$1" trials="${2:-15}"
  local logdir i pidf ready leaked wrapper_pid payload_pid child_pids child_count wait_i st deadline
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  i=1
  while [ "$i" -le "$trials" ]; do
    pidf="$logdir/payload.${i}.pid"
    ready="$logdir/ready.${i}"
    leaked="$logdir/leaked.${i}"
    rm -f "$pidf" "$ready" "$leaked"

    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      bash -c '
        source "$1"
        run_heavy vrt bash -c '\''
          printf "%s\n" "$$" > "$1"
          printf ready > "$2"
          sleep 10 | cat
          printf leaked > "$3"
        '\'' _ "$2" "$3" "$4"
      ' _ "$DIR/heavy-lock.sh" "$pidf" "$ready" "$leaked" \
      >"$logdir/out.${i}" 2>"$logdir/err.${i}" &
    wrapper_pid=$!
    trial_pid="$wrapper_pid"

    payload_pid=""
    child_pids=""
    child_count=0
    wait_i=0
    while [ "$wait_i" -lt 150 ]; do
      if [ -s "$ready" ] && [ -s "$pidf" ]; then
        payload_pid="$(tr -cd '0-9' < "$pidf")"
        if [ -n "$payload_pid" ]; then
          child_pids="$(pgrep -P "$payload_pid" 2>/dev/null | tr '\n' ' ' || true)"
          set -- $child_pids
          child_count=$#
          if [ "$child_count" -ge 2 ]; then
            break
          fi
        fi
      fi
      sleep 0.02
      wait_i=$((wait_i + 1))
    done
    [ -n "$payload_pid" ] && [ "$child_count" -ge 2 ] \
      || fail "no-continuation ($backend trial $i): payload/pipeline did not start (children: $child_pids)"
    trial_child_pids="$payload_pid $child_pids"

    kill -s TERM "$wrapper_pid" 2>/dev/null || true
    set +e
    wait "$wrapper_pid"
    st=$?
    set -e
    trial_pid=""
    [ "$st" -eq 143 ] \
      || fail "no-continuation ($backend trial $i): expected exit 143, got $st"

    deadline=$(( $(date +%s) + 2 ))
    while ! all_pids_gone "$payload_pid" $child_pids; do
      [ "$(date +%s)" -gt "$deadline" ] \
        && fail "no-continuation ($backend trial $i): payload $payload_pid or children ($child_pids) still alive"
      sleep 0.02
    done
    trial_child_pids=""
    [ ! -e "$leaked" ] \
      || fail "no-continuation ($backend trial $i): canceled payload executed next command"
    i=$((i + 1))
  done
  echo "no-continuation wrapper ($backend, ${trials} trials) ok"
}

cancel_tree_direct_no_continuation() {
  local trials="${1:-15}"
  local logdir i pidf ready leaked root_pid child_pids child_count wait_i deadline
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  i=1
  while [ "$i" -le "$trials" ]; do
    pidf="$logdir/tree.${i}.pid"
    ready="$logdir/tree-ready.${i}"
    leaked="$logdir/tree-leaked.${i}"
    rm -f "$pidf" "$ready" "$leaked"

    bash -c '
      printf "%s\n" "$$" > "$1"
      printf ready > "$2"
      sleep 10 | cat
      printf leaked > "$3"
    ' _ "$pidf" "$ready" "$leaked" \
      >"$logdir/tree-out.${i}" 2>"$logdir/tree-err.${i}" &
    root_pid=$!
    trial_pid="$root_pid"

    child_pids=""
    child_count=0
    wait_i=0
    while [ "$wait_i" -lt 150 ]; do
      if [ -s "$ready" ]; then
        child_pids="$(pgrep -P "$root_pid" 2>/dev/null | tr '\n' ' ' || true)"
        set -- $child_pids
        child_count=$#
        if [ "$child_count" -ge 2 ]; then
          break
        fi
      fi
      sleep 0.02
      wait_i=$((wait_i + 1))
    done
    [ "$child_count" -ge 2 ] \
      || fail "no-continuation tree (trial $i): pipeline children did not start (children: $child_pids)"
    trial_child_pids="$child_pids"

    heavy_signal_tree TERM "$root_pid"
    wait "$root_pid" 2>/dev/null || true
    trial_pid=""

    deadline=$(( $(date +%s) + 2 ))
    while ! all_pids_gone "$root_pid" $child_pids; do
      [ "$(date +%s)" -gt "$deadline" ] \
        && fail "no-continuation tree (trial $i): root $root_pid or children ($child_pids) still alive"
      sleep 0.02
    done
    trial_child_pids=""
    [ ! -e "$leaked" ] \
      || fail "no-continuation tree (trial $i): signaled shell executed next command"
    i=$((i + 1))
  done
  echo "no-continuation heavy_signal_tree (${trials} trials) ok"
}

# Verify direct SIGTERM to the python3 supervisor spawned inside run_heavy
# terminates the wrapped payload directly (no intermediate marker shell)
# without executing subsequent payload commands.
cancel_python3_supervisor_no_continuation() {
  local trials="${1:-10}"
  local logdir i pidf ready leaked wrapper_pid py_pid payload_pid payload_ppid child_pids child_count wait_i st deadline p
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  i=1
  while [ "$i" -le "$trials" ]; do
    pidf="$logdir/sup.${i}.pid"
    ready="$logdir/sup-ready.${i}"
    leaked="$logdir/sup-leaked.${i}"
    rm -f "$pidf" "$ready" "$leaked"

    HEAVY_LOCK_BACKEND=python3 HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      bash -c '
        source "$1"
        run_heavy vrt bash -c '\''
          printf "%s\n" "$$" > "$1"
          printf ready > "$2"
          sleep 10 | cat
          printf leaked > "$3"
        '\'' _ "$2" "$3" "$4"
      ' _ "$DIR/heavy-lock.sh" "$pidf" "$ready" "$leaked" \
      >"$logdir/sup-out.${i}" 2>"$logdir/sup-err.${i}" &
    wrapper_pid=$!
    trial_pid="$wrapper_pid"

    py_pid=""
    payload_pid=""
    child_pids=""
    child_count=0
    wait_i=0
    while [ "$wait_i" -lt 150 ]; do
      if [ -s "$ready" ] && [ -s "$pidf" ]; then
        payload_pid="$(tr -cd '0-9' < "$pidf")"
        py_pid="$(pgrep -P "$wrapper_pid" 2>/dev/null | head -n 1 || true)"
        if [ -n "$payload_pid" ] && [ -n "$py_pid" ]; then
          child_pids="$(pgrep -P "$payload_pid" 2>/dev/null | tr '\n' ' ' || true)"
          set -- $child_pids
          child_count=$#
          if [ "$child_count" -ge 2 ]; then
            break
          fi
        fi
      fi
      sleep 0.02
      wait_i=$((wait_i + 1))
    done
    [ -n "$py_pid" ] && [ -n "$payload_pid" ] && [ "$child_count" -ge 2 ] \
      || fail "no-continuation python3-supervisor (trial $i): process tree did not start"
    trial_child_pids="$payload_pid $child_pids"

    payload_ppid="$(ps -o ppid= -p "$payload_pid" 2>/dev/null | tr -d '[:space:]' || true)"
    [ "$payload_ppid" = "$py_pid" ] \
      || fail "no-continuation python3-supervisor (trial $i): payload ppid=$payload_ppid expected py_pid=$py_pid"

    kill -s TERM "$py_pid" 2>/dev/null || true
    set +e
    wait "$wrapper_pid"
    st=$?
    set -e
    trial_pid=""
    [ "$st" -eq 143 ] \
      || fail "no-continuation python3-supervisor (trial $i): expected exit 143, got $st"

    for p in $child_pids; do
      kill "$p" 2>/dev/null || true
    done
    deadline=$(( $(date +%s) + 2 ))
    while ! all_pids_gone "$payload_pid" $child_pids; do
      if [ "$(date +%s)" -gt "$deadline" ]; then
        for p in $child_pids; do
          kill -9 "$p" 2>/dev/null || true
        done
        break
      fi
      sleep 0.02
    done
    trial_child_pids=""
    [ ! -e "$leaked" ] \
      || fail "no-continuation python3-supervisor (trial $i): payload executed next command"
    i=$((i + 1))
  done
  echo "no-continuation python3 supervisor in run_heavy (${trials} trials) ok"
}

# Graceful SIGTERM cleanup regression: when run_heavy receives SIGTERM while
# the wrapped command traps SIGTERM for brief cleanup, the lock supervisor
# (flock or python3) must keep the slot lock held until the payload finishes
# cleanup and exits.
graceful_term_holds_slot_lock() {
  local backend="$1"
  local logdir pidf ready cleaned wrapper_pid payload_pid wait_i try_rc after_rc wp_rc
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")
  pidf="$logdir/graceful.pid"
  ready="$logdir/graceful.ready"
  cleaned="$logdir/graceful.cleaned"

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      source "$1"
      run_heavy vrt python3 -c '\''
import os, signal, sys, time
pidf, ready, cleaned = sys.argv[1:4]
open(pidf, "w").write(str(os.getpid()) + "\n")
def handle_term(signum, frame):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    time.sleep(0.35)
    open(cleaned, "w").write("cleaned\n")
    sys.exit(0)
signal.signal(signal.SIGTERM, handle_term)
open(ready, "w").write("ready\n")
while True:
    time.sleep(1)
'\'' "$2" "$3" "$4"
    ' _ "$DIR/heavy-lock.sh" "$pidf" "$ready" "$cleaned" \
    >"$logdir/out" 2>"$logdir/err" &
  wrapper_pid=$!
  trial_pid="$wrapper_pid"

  payload_pid=""
  wait_i=0
  while [ "$wait_i" -lt 150 ]; do
    if [ -s "$ready" ] && [ -s "$pidf" ]; then
      payload_pid="$(tr -cd '0-9' < "$pidf")"
      [ -n "$payload_pid" ] && break
    fi
    sleep 0.02
    wait_i=$((wait_i + 1))
  done
  [ -n "$payload_pid" ] || fail "graceful-term ($backend): payload did not start"
  trial_child_pids="$payload_pid"

  kill -s TERM "$wrapper_pid" 2>/dev/null || true
  sleep 0.12

  if process_gone "$payload_pid"; then
    fail "graceful-term ($backend): payload exited before cleanup window"
  fi
  set +e
  HEAVY_LOCK_BACKEND="$backend" heavy_with_lock try "$HEAVY_LOCK_DIR/vrt.1.lock" true
  try_rc=$?
  set -e
  [ "$try_rc" -eq 75 ] \
    || fail "graceful-term ($backend): slot lock was released while payload still running (try_rc=$try_rc)"

  set +e
  wait "$wrapper_pid"
  wp_rc=$?
  set -e
  trial_pid=""
  trial_child_pids=""
  [ "$wp_rc" -eq 143 ] || fail "graceful-term ($backend): expected wrapper exit 143, got $wp_rc"
  [ -s "$cleaned" ] || fail "graceful-term ($backend): payload cleanup did not complete"
  process_gone "$payload_pid" || fail "graceful-term ($backend): payload still alive after wrapper exit"

  set +e
  HEAVY_LOCK_BACKEND="$backend" heavy_with_lock try "$HEAVY_LOCK_DIR/vrt.1.lock" true
  after_rc=$?
  set -e
  [ "$after_rc" -eq 0 ] \
    || fail "graceful-term ($backend): slot lock not released after payload finished (after_rc=$after_rc)"
  echo "graceful-term slot lock ($backend) ok"
}

echo "test: canceling active wrapper never continues to next payload command"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  cancel_wrapper_no_continuation flock 15
fi
if command -v python3 >/dev/null 2>&1; then
  cancel_wrapper_no_continuation python3 15
  cancel_python3_supervisor_no_continuation 10
fi
cancel_tree_direct_no_continuation 15

echo "test: SIGTERM during graceful payload cleanup keeps slot lock held until payload exits"
if command -v python3 >/dev/null 2>&1; then
  if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
    graceful_term_holds_slot_lock flock
  fi
  graceful_term_holds_slot_lock python3
fi

echo "test: a SIGKILL ticket expires so the next gate proceeds"
reset_lock_dir
logdir="$HEAVY_LOCK_DIR/logs"
(umask 077 && mkdir -p "$logdir")
run_heavy vrt bash -c 'printf hold > "$1"; sleep 6' _ "$logdir/holder" \
  >"$logdir/holder.out" 2>"$logdir/holder.err" &
holder=$!
track "$holder"
wait_for "$logdir/holder" hold || fail "SIGKILL: holder did not start"
run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/killed" \
  >"$logdir/killed.out" 2>"$logdir/killed.err" &
killed=$!
track "$killed"
wait_for "$logdir/killed.err" waiting || fail "SIGKILL: waiter did not wait"
tleak="$(ticket_for "$killed")" || fail "SIGKILL: no ticket"
kill -9 "$killed" || true
sleep 0.3
[ -e "$tleak" ] || fail "SIGKILL: ticket vanished without a scanner or a trap"
run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/next" \
  >"$logdir/next.out" 2>"$logdir/next.err" &
next=$!
track "$next"
deadline=$(( $(date +%s) + 3 ))
while [ -e "$tleak" ]; do
  [ "$(date +%s)" -gt "$deadline" ] && fail "SIGKILL: dead ticket was not expired"
  sleep 0.1
done
if [ -f "$logdir/holder" ] && [ -f "$logdir/next" ]; then
  # next must not finish before the holder releases; the file appears when it runs
  :
fi
deadline=$(( $(date +%s) + 12 ))
while [ ! -f "$logdir/next" ]; do
  [ "$(date +%s)" -gt "$deadline" ] && fail "SIGKILL: next gate did not proceed"
  sleep 0.2
done
wait "$holder" || fail "SIGKILL: holder failed"
wait "$next" || fail "SIGKILL: next gate failed"
wait "$killed" 2>/dev/null || true
echo "SIGKILL ok"

echo "test: vrt and cargo refuse below the disk floor"
reset_lock_dir
logdir="$HEAVY_LOCK_DIR/logs"
(umask 077 && mkdir -p "$logdir")
for class in vrt cargo; do
  set +e
  HEAVY_DISK_VOLUMES="$HEAVY_LOCK_DIR" HEAVY_DISK_FLOOR_GIB=999999999 \
    run_heavy "$class" bash -c 'printf ran > "$1"' _ "$logdir/$class" \
    2>"$logdir/$class.err"
  st=$?
  set -e
  [ "$st" != 0 ] || fail "disk floor: $class ran below the floor"
  [ ! -e "$logdir/$class" ] || fail "disk floor: $class command started"
  grep -q "refusing class=${class}" "$logdir/$class.err" \
    || fail "disk floor: $class printed no refusal"
  ls "$HEAVY_LOCK_DIR/${class}.q"/*.ticket >/dev/null 2>&1 \
    && fail "disk floor: $class left a ticket"
done
echo "disk floor refusal ok"

echo "test: node ignores the disk floor; vrt runs above it; unmounted volumes are skipped"
HEAVY_DISK_VOLUMES="$HEAVY_LOCK_DIR" HEAVY_DISK_FLOOR_GIB=999999999 \
  run_heavy node bash -c 'printf ran > "$1"' _ "$logdir/node"
[ -f "$logdir/node" ] || fail "disk floor: node did not run"
HEAVY_DISK_VOLUMES="$HEAVY_LOCK_DIR /nonexistent-heavy-lock-volume" HEAVY_DISK_FLOOR_GIB=0 \
  run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/vrt-ok"
[ -f "$logdir/vrt-ok" ] || fail "disk floor: vrt did not run above the floor"
echo "disk floor pass ok"

echo "test: the floor is rechecked after the queue wait"
late_vol="$HEAVY_LOCK_DIR/late-volume"
run_heavy vrt bash -c 'printf hold > "$1"; sleep 3' _ "$logdir/late-holder" \
  >"$logdir/late-holder.out" 2>"$logdir/late-holder.err" &
holder=$!
track "$holder"
wait_for "$logdir/late-holder" hold || fail "recheck: holder did not start"
HEAVY_DISK_VOLUMES="$late_vol" HEAVY_DISK_FLOOR_GIB=999999999 \
  run_heavy vrt bash -c 'printf ran > "$1"' _ "$logdir/late" \
  >"$logdir/late.out" 2>"$logdir/late.err" &
late=$!
track "$late"
wait_for "$logdir/late.err" waiting || fail "recheck: waiter did not queue"
mkdir -p "$late_vol"
set +e
wait "$late"
st=$?
set -e
[ "$st" != 0 ] || fail "recheck: waiter ran below the floor"
[ ! -e "$logdir/late" ] || fail "recheck: waiter command started"
grep -q 'refusing class=vrt' "$logdir/late.err" || fail "recheck: no refusal"
wait "$holder" || fail "recheck: holder failed"
ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 && fail "recheck: ticket left behind"
echo "disk floor recheck ok"

echo "test: fresh lock dirs are 0700 and group/world-writable lock dirs are refused"
reset_lock_dir
fresh_dir="$HEAVY_LOCK_DIR/fresh"
HEAVY_LOCK_DIR="$fresh_dir" run_heavy node true
[ "$(heavy_dir_mode "$fresh_dir")" = "700" ] || fail "perms: fresh lock dir mode=$(heavy_dir_mode "$fresh_dir")"
[ "$(heavy_dir_mode "$fresh_dir/node.q")" = "700" ] || fail "perms: fresh queue dir mode=$(heavy_dir_mode "$fresh_dir/node.q")"

for bad_mode in 775 777; do
  wide_dir="$HEAVY_LOCK_DIR/wide-${bad_mode}"
  mkdir -p "$wide_dir"
  chmod "$bad_mode" "$wide_dir"
  set +e
  HEAVY_LOCK_DIR="$wide_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/wide-${bad_mode}.err"
  st=$?
  set -e
  [ "$st" != 0 ] || fail "perms: 0${bad_mode} lock dir was not refused"
  grep -q "group- or world-writable" "$HEAVY_LOCK_DIR/wide-${bad_mode}.err" \
    || fail "perms: 0${bad_mode} error message: $(cat "$HEAVY_LOCK_DIR/wide-${bad_mode}.err")"
done
echo "directory permissions ok"

echo "test: symlink lock directory, queue directory, lock files, and tickets are refused or safely removed"
sym_target="$HEAVY_LOCK_DIR/target"
mkdir -m 700 -p "$sym_target"
sym_lockdir="$HEAVY_LOCK_DIR/sym-lockdir"
ln -s "$sym_target" "$sym_lockdir"
set +e
HEAVY_LOCK_DIR="$sym_lockdir" run_heavy node true 2>"$HEAVY_LOCK_DIR/sym1.err"
st=$?
set -e
[ "$st" != 0 ] || fail "symlink lockdir: run_heavy succeeded"
grep -q "refusing symlink" "$HEAVY_LOCK_DIR/sym1.err" || fail "symlink lockdir: wrong error: $(cat "$HEAVY_LOCK_DIR/sym1.err")"

for sym_trailing in "${sym_lockdir}/" "${sym_lockdir}///"; do
  set +e
  HEAVY_LOCK_DIR="$sym_trailing" run_heavy node true 2>"$HEAVY_LOCK_DIR/sym1-slash.err"
  st=$?
  set -e
  [ "$st" != 0 ] || fail "symlink lockdir trailing slash ($sym_trailing): run_heavy succeeded"
  grep -q "refusing symlink" "$HEAVY_LOCK_DIR/sym1-slash.err" \
    || fail "symlink lockdir trailing slash ($sym_trailing): wrong error: $(cat "$HEAVY_LOCK_DIR/sym1-slash.err")"
done

qsym_dir="$HEAVY_LOCK_DIR/qsym"
mkdir -m 700 -p "$qsym_dir"
ln -s "$sym_target" "$qsym_dir/node.q"
set +e
HEAVY_LOCK_DIR="$qsym_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/sym2.err"
st=$?
set -e
[ "$st" != 0 ] || fail "symlink qdir: run_heavy succeeded"

fsym_dir="$HEAVY_LOCK_DIR/fsym"
mkdir -m 700 -p "$fsym_dir"
victim="$HEAVY_LOCK_DIR/victim"
printf 'intact\n' > "$victim"
ln -s "$victim" "$fsym_dir/node.issue.lock"
set +e
HEAVY_LOCK_DIR="$fsym_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/sym3.err"
st=$?
set -e
[ "$st" != 0 ] || fail "symlink issue lockfile: run_heavy succeeded"
[ "$(cat "$victim")" = "intact" ] || fail "symlink issue lockfile clobbered victim"

rm -f "$fsym_dir/node.issue.lock"
ln -s "$victim" "$fsym_dir/node.1.lock"
set +e
HEAVY_LOCK_DIR="$fsym_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/sym4.err"
st=$?
set -e
[ "$st" != 0 ] || fail "symlink slot lockfile: run_heavy succeeded"
[ "$(cat "$victim")" = "intact" ] || fail "symlink slot lockfile clobbered victim"

if command -v python3 >/dev/null 2>&1; then
  set +e
  HEAVY_LOCK_BACKEND=python3 HEAVY_LOCK_DIR="$fsym_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/sym5.err"
  st=$?
  set -e
  [ "$st" != 0 ] || fail "python3 O_NOFOLLOW: run_heavy succeeded on symlink slot lockfile"
fi

# Symlink ticket inside queue dir must be unlinked without touching target.
tsym_dir="$HEAVY_LOCK_DIR/tsym"
(umask 077 && mkdir -p "$tsym_dir/node.q")
ticket_victim="$HEAVY_LOCK_DIR/ticket-victim"
printf 'untouched\n' > "$ticket_victim"
ln -s "$ticket_victim" "$tsym_dir/node.q/00000000000000000001.ticket"
HEAVY_LOCK_DIR="$tsym_dir" run_heavy node true
[ ! -L "$tsym_dir/node.q/00000000000000000001.ticket" ] || fail "symlink ticket was not removed"
[ "$(cat "$ticket_victim")" = "untouched" ] || fail "symlink ticket target was modified"
echo "symlink refusal ok"

echo "test: malformed ticket filenames, PIDs, and epochs cannot inject Bash arithmetic"
inj_dir="$HEAVY_LOCK_DIR/inj"
(umask 077 && mkdir -p "$inj_dir/node.q")
pwn_name="$inj_dir/pwn_name"
pwn_pid="$HEAVY_LOCK_DIR/pwn_pid"
pwn_epoch="$HEAVY_LOCK_DIR/pwn_epoch"
# Crafted filename (no slashes, valid POSIX filename) that would execute touch
# if expanded unvalidated in $((10#...)).
: > "$inj_dir/node.q/a[\$(touch pwn_name)].ticket"
# Crafted PID and epoch contents with a live PID for the epoch case.
printf 'a[$(touch %s)] 1700000000\n' "$pwn_pid" > "$inj_dir/node.q/00000000000000000001.ticket"
printf '%s a[$(touch %s)]\n' "$$" "$pwn_epoch" > "$inj_dir/node.q/00000000000000000002.ticket"
(cd "$inj_dir" && HEAVY_LOCK_DIR="$inj_dir" run_heavy node true)
[ ! -e "$pwn_name" ] || fail "arithmetic injection via ticket filename"
[ ! -e "$pwn_pid" ] || fail "arithmetic injection via ticket PID"
[ ! -e "$pwn_epoch" ] || fail "arithmetic injection via ticket epoch"
ls "$inj_dir/node.q"/*.ticket >/dev/null 2>&1 && fail "malformed tickets were not reaped"
echo "arithmetic injection immunity ok"

echo "test: wrapped command exiting 75 is returned once without retrying"
exit75_dir="$HEAVY_LOCK_DIR/exit75"
count75="$HEAVY_LOCK_DIR/count75"
: > "$count75"
set +e
HEAVY_LOCK_DIR="$exit75_dir" run_heavy node bash -c 'printf x >> "$1"; exit 75' _ "$count75"
st=$?
set -e
[ "$st" = 75 ] || fail "exit 75: expected 75, got $st"
[ "$(wc -c < "$count75" | tr -d ' ')" = "1" ] || fail "exit 75: command ran more than once"
ls "$exit75_dir/node.q"/*.ticket >/dev/null 2>&1 && fail "exit 75: ticket left behind"
echo "exit 75 ok"

echo "test: pre-start backend errors (EACCES and unknown backend) fail closed without looping"
eacces_dir="$HEAVY_LOCK_DIR/eacces"
mkdir -m 700 -p "$eacces_dir"
if [ "$(id -u)" -ne 0 ]; then
  : > "$eacces_dir/node.1.lock"
  chmod 000 "$eacces_dir/node.1.lock"
  set +e
  HEAVY_LOCK_DIR="$eacces_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/eacces.err"
  st=$?
  set -e
  chmod 600 "$eacces_dir/node.1.lock"
  [ "$st" != 0 ] || fail "EACCES: run_heavy succeeded on mode 000 slot lockfile"
  ls "$eacces_dir/node.q"/*.ticket >/dev/null 2>&1 && fail "EACCES: ticket left behind"
fi
set +e
HEAVY_LOCK_BACKEND=bogus HEAVY_LOCK_DIR="$eacces_dir" run_heavy node true 2>"$HEAVY_LOCK_DIR/bogus.err"
st=$?
set -e
[ "$st" != 0 ] || fail "unknown backend: run_heavy succeeded"
echo "backend error propagation ok"

echo "test: non-numeric HEAVY_DISK_FLOOR_GIB fails closed"
for bad_floor in abc -5 "10 GiB"; do
  set +e
  HEAVY_DISK_VOLUMES="$HEAVY_LOCK_DIR" HEAVY_DISK_FLOOR_GIB="$bad_floor" \
    run_heavy vrt bash -c 'printf ran > "$1"' _ "$HEAVY_LOCK_DIR/bad-floor" \
    2>"$HEAVY_LOCK_DIR/bad-floor.err"
  st=$?
  set -e
  [ "$st" != 0 ] || fail "bad floor ($bad_floor): run_heavy succeeded"
  [ ! -e "$HEAVY_LOCK_DIR/bad-floor" ] || fail "bad floor ($bad_floor): command ran"
  grep -q "non-negative integer" "$HEAVY_LOCK_DIR/bad-floor.err" \
    || fail "bad floor ($bad_floor): missing error: $(cat "$HEAVY_LOCK_DIR/bad-floor.err")"
done
echo "non-numeric disk floor refusal ok"

# Subshell trap preservation regression: locally installed EXIT/INT/TERM traps
# inside a subshell must survive run_heavy, while backgrounded and bare-subshell
# invocations without local traps must never re-arm or fire the parent shell's
# cleanup handlers.
subshell_traps_preserved() {
  local backend="$1"
  local logdir log_local log_term log_same log_bg term_st
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  # 1. Subshell-installed EXIT trap survives run_heavy (even when parent also has EXIT/TERM).
  log_local="$logdir/local.log"
  : > "$log_local"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      set -euo pipefail
      source "$1"
      log="$2"
      trap "printf P_EXIT: >> \"$log\"" EXIT
      trap "printf P_TERM: >> \"$log\"" TERM
      (
        trap "printf S_EXIT: >> \"$log\"" EXIT
        run_heavy node /usr/bin/true
      )
      [ "$(cat "$log")" = "S_EXIT:" ] || exit 91
    ' _ "$DIR/heavy-lock.sh" "$log_local" \
    >"$logdir/local.out" 2>"$logdir/local.err" \
    || fail "subshell-traps ($backend): local EXIT test failed: $(cat "$logdir/local.err")"
  [ "$(cat "$log_local")" = "S_EXIT:P_EXIT:" ] \
    || fail "subshell-traps ($backend): unexpected local EXIT log: $(cat "$log_local")"

  # 2. Subshell-installed TERM and INT traps survive run_heavy and TERM fires afterward.
  log_term="$logdir/term.log"
  : > "$log_term"
  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      set -euo pipefail
      source "$1"
      log="$2"
      pidf="$3"
      trap "printf P_TERM: >> \"$log\"" TERM
      set +e
      (
        trap "printf S_INT: >> \"$log\"" INT
        trap "printf S_TERM: >> \"$log\"; exit 42" TERM
        run_heavy node /usr/bin/true
        case "$(trap -p INT || true)" in
          *S_INT:*) ;;
          *) exit 92 ;;
        esac
        sh -c "echo \$PPID" > "$pidf"
        sub_pid="$(tr -cd 0-9 < "$pidf")"
        kill -s TERM "$sub_pid"
        exit 93
      )
      exit $?
    ' _ "$DIR/heavy-lock.sh" "$log_term" "$logdir/term.pid" \
    >"$logdir/term.out" 2>"$logdir/term.err"
  term_st=$?
  set -e
  [ "$term_st" = 42 ] \
    || fail "subshell-traps ($backend): local TERM handler expected exit 42, got $term_st ($(cat "$logdir/term.err"))"
  [ "$(cat "$log_term")" = "S_TERM:" ] \
    || fail "subshell-traps ($backend): unexpected local TERM log: $(cat "$log_term")"

  # 3. Subshell-installed EXIT trap with identical command string to parent still runs.
  log_same="$logdir/same.log"
  : > "$log_same"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      set -euo pipefail
      source "$1"
      log="$2"
      trap "printf SAME: >> \"$log\"" EXIT
      (
        trap "printf SAME: >> \"$log\"" EXIT
        run_heavy node /usr/bin/true
      )
      [ "$(cat "$log")" = "SAME:" ] || exit 94
    ' _ "$DIR/heavy-lock.sh" "$log_same" \
    >"$logdir/same.out" 2>"$logdir/same.err" \
    || fail "subshell-traps ($backend): identical EXIT test failed: $(cat "$logdir/same.err")"
  [ "$(cat "$log_same")" = "SAME:SAME:" ] \
    || fail "subshell-traps ($backend): unexpected identical EXIT log: $(cat "$log_same")"

  # 4. Backgrounded run_heavy and bare subshell without local traps must never fire parent cleanup.
  log_bg="$logdir/bg.log"
  : > "$log_bg"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      set -euo pipefail
      source "$1"
      log="$2"
      trap "printf P_EXIT: >> \"$log\"" EXIT
      trap "printf P_TERM: >> \"$log\"" TERM
      run_heavy node /usr/bin/true &
      wait "$!"
      (
        run_heavy node /usr/bin/true
      )
      [ ! -s "$log" ] || exit 95
    ' _ "$DIR/heavy-lock.sh" "$log_bg" \
    >"$logdir/bg.out" 2>"$logdir/bg.err" \
    || fail "subshell-traps ($backend): parent trap leaked into background/subshell: $(cat "$log_bg")"
  [ "$(cat "$log_bg")" = "P_EXIT:" ] \
    || fail "subshell-traps ($backend): unexpected parent EXIT count: $(cat "$log_bg")"

  echo "subshell-traps ($backend) ok"
}

echo "test: subshell-installed EXIT/INT/TERM traps are preserved without firing parent cleanup"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  subshell_traps_preserved flock
fi
if command -v python3 >/dev/null 2>&1; then
  subshell_traps_preserved python3
fi

# Bash command resolution regression: shell builtins (such as `:` and `true`)
# and exported functions (`export -f`) must work through run_heavy while
# keeping exit codes (75, 127), inherited FDs, background-child lock release,
# and no-continuation cancellation intact under both flock and python3.
builtin_and_exported_function_resolution() {
  local backend="$1"
  local logdir out_fn out75 fd_in fd_out bg_pidf bg_pid elapsed_ms deadline
  local cancel_ready cancel_leaked cancel_pid st
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  # 1. Shell builtins (`:`, `true`, `false`, `printf`).
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node : \
    >"$logdir/colon.out" 2>"$logdir/colon.err" \
    || fail "cmd-resolution ($backend): builtin ':' failed: $(cat "$logdir/colon.err")"

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node true \
    >"$logdir/true.out" 2>"$logdir/true.err" \
    || fail "cmd-resolution ($backend): builtin 'true' failed"

  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node false \
    >"$logdir/false.out" 2>"$logdir/false.err"
  st=$?
  set -e
  [ "$st" = 1 ] || fail "cmd-resolution ($backend): builtin 'false' expected 1, got $st"

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node printf '%s' builtin-ok \
    >"$logdir/printf.out" 2>"$logdir/printf.err" \
    || fail "cmd-resolution ($backend): builtin 'printf' failed"
  [ "$(cat "$logdir/printf.out")" = "builtin-ok" ] \
    || fail "cmd-resolution ($backend): unexpected printf output: $(cat "$logdir/printf.out")"

  # 2. Exported functions (normal exit, exit 75 without retry, inherited FD 3).
  out_fn="$logdir/fn.out"
  out75="$logdir/fn75.out"
  fd_in="$logdir/fd.in"
  fd_out="$logdir/fd.out"
  printf 'exported-fd-payload\n' > "$fd_in"

  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      set -euo pipefail
      source "$1"
      heavy_test_exported_fn() {
        printf "fn:%s:%s" "$1" "$2" >> "$3"
        return "$4"
      }
      heavy_test_fd_fn() {
        local line
        IFS= read -r line <&3
        printf "%s\n" "$line" > "$1"
      }
      export -f heavy_test_exported_fn heavy_test_fd_fn
      run_heavy node heavy_test_exported_fn alpha beta "$2" 0
      set +e
      run_heavy node heavy_test_exported_fn x y "$3" 75
      st=$?
      set -e
      [ "$st" = 75 ] || exit 91
      exec 3<"$4"
      run_heavy node heavy_test_fd_fn "$5"
      exec 3<&-
    ' _ "$DIR/heavy-lock.sh" "$out_fn" "$out75" "$fd_in" "$fd_out" \
    >"$logdir/fn.stdout" 2>"$logdir/fn.stderr" \
    || fail "cmd-resolution ($backend): exported function failed: $(cat "$logdir/fn.stderr")"
  [ "$(cat "$out_fn")" = "fn:alpha:beta" ] \
    || fail "cmd-resolution ($backend): unexpected exported fn output: $(cat "$out_fn")"
  [ "$(cat "$out75")" = "fn:x:y" ] \
    || fail "cmd-resolution ($backend): exported fn exit 75 retried or corrupted: $(cat "$out75")"
  [ "$(cat "$fd_out")" = "exported-fd-payload" ] \
    || fail "cmd-resolution ($backend): exported fn lost inherited FD 3: $(cat "$fd_out")"
  ls "$HEAVY_LOCK_DIR/node.q"/*.ticket >/dev/null 2>&1 \
    && fail "cmd-resolution ($backend): leftover ticket after exported fn"

  # 3. Exported function leaving a background sleeper still releases slot immediately.
  bg_pidf="$logdir/fn-bg.pid"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      set -euo pipefail
      source "$1"
      heavy_test_bg_fn() {
        sleep 5 >/dev/null 2>&1 &
        printf "%s\n" "$!" > "$1"
      }
      export -f heavy_test_bg_fn
      run_heavy node heavy_test_bg_fn "$2"
    ' _ "$DIR/heavy-lock.sh" "$bg_pidf" \
    >"$logdir/fnbg.out" 2>"$logdir/fnbg.err" \
    || fail "cmd-resolution ($backend): exported bg fn failed"
  bg_pid="$(tr -cd '0-9' < "$bg_pidf")"
  [ -n "$bg_pid" ] || fail "cmd-resolution ($backend): missing exported bg sleeper pid"
  track_pid_only "$bg_pid"
  if command -v python3 >/dev/null 2>&1; then
    elapsed_ms="$(
      HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
        python3 - "$DIR/heavy-lock.sh" <<'PY'
import subprocess, sys, time
t0 = time.monotonic()
res = subprocess.run(
    ["bash", "-c", 'source "$1"; run_heavy node :', "_", sys.argv[1]],
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False,
)
elapsed_ms = int((time.monotonic() - t0) * 1000)
if res.returncode != 0:
    sys.stderr.write(f"rc={res.returncode}: {res.stderr}\n")
    sys.exit(res.returncode)
print(elapsed_ms)
PY
    )" || fail "cmd-resolution ($backend): follow-up builtin ':' failed"
    [ "$elapsed_ms" -lt 2000 ] \
      || fail "cmd-resolution ($backend): exported bg sleeper held slot (${elapsed_ms}ms)"
  fi
  kill "$bg_pid" 2>/dev/null || true
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$bg_pid"; do
    if [ "$(date +%s)" -gt "$deadline" ]; then
      kill -9 "$bg_pid" 2>/dev/null || true
      break
    fi
    sleep 0.05
  done

  # 4. Cancelling an exported function with SIGTERM must not run post-wait continuation.
  cancel_ready="$logdir/fn-cancel.ready"
  cancel_leaked="$logdir/fn-cancel.leaked"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    bash -c '
      source "$1"
      heavy_test_cancel_fn() {
        printf ready > "$1"
        sleep 10 | cat
        printf leaked > "$2"
      }
      export -f heavy_test_cancel_fn
      run_heavy vrt heavy_test_cancel_fn "$2" "$3"
    ' _ "$DIR/heavy-lock.sh" "$cancel_ready" "$cancel_leaked" \
    >"$logdir/fncancel.out" 2>"$logdir/fncancel.err" &
  cancel_pid=$!
  track "$cancel_pid"
  wait_for "$cancel_ready" ready || fail "cmd-resolution ($backend): exported cancel fn did not start"
  sleep 0.1
  kill -s TERM "$cancel_pid"
  set +e
  wait "$cancel_pid"
  st=$?
  set -e
  [ "$st" = 143 ] || fail "cmd-resolution ($backend): cancelled exported fn expected 143, got $st"
  [ ! -e "$cancel_leaked" ] \
    || fail "cmd-resolution ($backend): cancelled exported fn leaked continuation"
  ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 \
    && fail "cmd-resolution ($backend): leftover ticket after cancelled exported fn"

  # 5. Missing and dash-prefixed command names still exit 127 cleanly.
  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node no-such-heavy-lock-command-xyz \
    >"$logdir/missing.out" 2>"$logdir/missing.err"
  st=$?
  set -e
  [ "$st" = 127 ] || fail "cmd-resolution ($backend): missing command expected 127, got $st"

  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node -nonexistent-heavy-lock-cmd \
    >"$logdir/dash-missing.out" 2>"$logdir/dash-missing.err"
  st=$?
  set -e
  [ "$st" = 127 ] \
    || fail "cmd-resolution ($backend): dash-prefixed missing command expected 127, got $st"

  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_heavy node -l /usr/bin/true \
    >"$logdir/dash-l.out" 2>"$logdir/dash-l.err"
  st=$?
  set -e
  [ "$st" = 127 ] \
    || fail "cmd-resolution ($backend): '-l /usr/bin/true' expected 127, got $st"
  ls "$HEAVY_LOCK_DIR/node.q"/*.ticket >/dev/null 2>&1 \
    && fail "cmd-resolution ($backend): leftover ticket after missing command"

  echo "cmd-resolution ($backend) ok"
}

echo "test: builtins and exported functions work through run_heavy under flock and python3"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  builtin_and_exported_function_resolution flock
fi
if command -v python3 >/dev/null 2>&1; then
  builtin_and_exported_function_resolution python3
fi

# SIGPIPE disposition regression: an explicitly ignored SIGPIPE (both in-shell
# `trap "" PIPE` and execve-inherited SIG_IGN where Bash 3.2 prints empty
# `trap -p PIPE`) must stay SIG_IGN in the wrapped process, while default and
# caught SIGPIPE must deliver SIG_DFL (exit 141) under both flock and python3.
sigpipe_disposition_parity() {
  local backend="$1"
  local logdir lockf ign_direct ign_run exec_ign_direct exec_ign_run dfl_direct dfl_run caught_run st
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")
  lockf="$HEAVY_LOCK_DIR/sigpipe.lock"

  # 1. In-shell ignored SIGPIPE (trap "" PIPE) survives SIGPIPE through heavy_with_lock and run_heavy.
  ign_direct="$logdir/ign-direct"
  ign_run="$logdir/ign-run"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    run_with_sigpipe_dfl "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      trap "" PIPE
      heavy_with_lock try "$2" "${BASH:-bash}" -c '\''
        kill -s PIPE "$$"
        printf survived > "$1"
      '\'' _ "$3"
      run_heavy node "${BASH:-bash}" -c '\''
        kill -s PIPE "$$"
        printf survived > "$1"
      '\'' _ "$4"
    ' _ "$DIR/heavy-lock.sh" "$lockf" "$ign_direct" "$ign_run" \
    >"$logdir/ign.out" 2>"$logdir/ign.err" \
    || fail "sigpipe ($backend): trap \"\" PIPE command failed: $(cat "$logdir/ign.err")"
  [ "$(cat "$ign_direct")" = "survived" ] \
    || fail "sigpipe ($backend): heavy_with_lock did not preserve ignored SIGPIPE"
  [ "$(cat "$ign_run")" = "survived" ] \
    || fail "sigpipe ($backend): run_heavy did not preserve ignored SIGPIPE"

  # 2. execve-inherited SIG_IGN (empty `trap -p PIPE` on Bash 3.2) survives SIGPIPE.
  exec_ign_direct="$logdir/exec-ign-direct"
  exec_ign_run="$logdir/exec-ign-run"
  cat > "$logdir/exec-ign-runner.sh" <<'EOF'
set -euo pipefail
source "$1"
heavy_with_lock try "$2" "${BASH:-bash}" -c '
  kill -s PIPE "$$"
  printf survived > "$1"
' _ "$3"
run_heavy node "${BASH:-bash}" -c '
  kill -s PIPE "$$"
  printf survived > "$1"
' _ "$4"
EOF
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      trap "" PIPE
      exec "${BASH:-bash}" "$1" "$2" "$3" "$4" "$5"
    ' _ "$logdir/exec-ign-runner.sh" "$DIR/heavy-lock.sh" "$lockf" "$exec_ign_direct" "$exec_ign_run" \
    >"$logdir/exec-ign.out" 2>"$logdir/exec-ign.err" \
    || fail "sigpipe ($backend): execve-inherited SIG_IGN command failed: $(cat "$logdir/exec-ign.err")"
  [ "$(cat "$exec_ign_direct")" = "survived" ] \
    || fail "sigpipe ($backend): heavy_with_lock did not preserve execve-inherited SIG_IGN"
  [ "$(cat "$exec_ign_run")" = "survived" ] \
    || fail "sigpipe ($backend): run_heavy did not preserve execve-inherited SIG_IGN"

  # 3. Default SIGPIPE terminates wrapped Bash with exit 141 (SIGPIPE) without leaking.
  # 4. Caught SIGPIPE handler in caller resets to SIG_DFL across exec (POSIX parity).
  if can_test_sigpipe_dfl; then
    dfl_direct="$logdir/dfl-direct"
    dfl_run="$logdir/dfl-run"
    set +e
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      run_with_sigpipe_dfl "${BASH:-bash}" -c '
        source "$1"
        heavy_with_lock try "$2" "${BASH:-bash}" -c '\''
          kill -s PIPE "$$"
          printf leaked > "$1"
        '\'' _ "$3"
      ' _ "$DIR/heavy-lock.sh" "$lockf" "$dfl_direct" \
      >"$logdir/dfld.out" 2>"$logdir/dfld.err"
    st=$?
    set -e
    [ "$st" = 141 ] || fail "sigpipe ($backend): default heavy_with_lock expected 141, got $st"
    [ ! -e "$dfl_direct" ] || fail "sigpipe ($backend): default heavy_with_lock survived SIGPIPE"

    set +e
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      run_with_sigpipe_dfl "${BASH:-bash}" -c '
        source "$1"
        run_heavy node "${BASH:-bash}" -c '\''
          kill -s PIPE "$$"
          printf leaked > "$1"
        '\'' _ "$2"
      ' _ "$DIR/heavy-lock.sh" "$dfl_run" \
      >"$logdir/dflr.out" 2>"$logdir/dflr.err"
    st=$?
    set -e
    [ "$st" = 141 ] || fail "sigpipe ($backend): default run_heavy expected 141, got $st"
    [ ! -e "$dfl_run" ] || fail "sigpipe ($backend): default run_heavy survived SIGPIPE"

    caught_run="$logdir/caught-run"
    set +e
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      run_with_sigpipe_dfl "${BASH:-bash}" -c '
        source "$1"
        trap "echo caught >/dev/null" PIPE
        run_heavy node "${BASH:-bash}" -c '\''
          kill -s PIPE "$$"
          printf leaked > "$1"
        '\'' _ "$2"
      ' _ "$DIR/heavy-lock.sh" "$caught_run" \
      >"$logdir/caught.out" 2>"$logdir/caught.err"
    st=$?
    set -e
    [ "$st" = 141 ] || fail "sigpipe ($backend): caught PIPE caller expected child 141, got $st"
    [ ! -e "$caught_run" ] || fail "sigpipe ($backend): caught PIPE caller leaked SIG_IGN"
  else
    echo "SKIP: sigpipe ($backend) default/caught assertions (inherited SIGPIPE=SIG_IGN and neither python3 nor perl available)"
  fi

  echo "sigpipe ($backend) ok"
}

echo "test: ignored and default SIGPIPE dispositions are preserved under flock and python3"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  sigpipe_disposition_parity flock
fi
if command -v python3 >/dev/null 2>&1; then
  sigpipe_disposition_parity python3
fi

echo "test: Bash 3.2 inherited-SIGPIPE probe distinguishes SIG_IGN from SIG_DFL and caught PIPE"
if can_test_sigpipe_dfl; then
  set +e
  run_with_sigpipe_dfl "${BASH:-bash}" -c 'source "$1"; heavy_sigpipe_probe_inherited_ign' _ "$DIR/heavy-lock.sh"
  st=$?
  set -e
  [ "$st" = 1 ] || fail "sigpipe-probe: SIG_DFL expected 1, got $st"

  set +e
  run_with_sigpipe_dfl "${BASH:-bash}" -c 'source "$1"; trap "echo caught >/dev/null" PIPE; heavy_sigpipe_probe_inherited_ign' _ "$DIR/heavy-lock.sh"
  st=$?
  set -e
  [ "$st" = 1 ] || fail "sigpipe-probe: caught PIPE expected 1, got $st"
else
  echo "SKIP: sigpipe-probe SIG_DFL/caught assertions (inherited SIGPIPE=SIG_IGN and neither python3 nor perl available)"
fi

set +e
run_with_sigpipe_dfl "${BASH:-bash}" -c 'source "$1"; trap "" PIPE; heavy_sigpipe_probe_inherited_ign' _ "$DIR/heavy-lock.sh"
st=$?
set -e
[ "$st" = 0 ] || fail "sigpipe-probe: in-shell SIG_IGN expected 0, got $st"

set +e
"${BASH:-bash}" -c '
  trap "" PIPE
  exec "${BASH:-bash}" -c '\''source "$1"; heavy_sigpipe_probe_inherited_ign'\'' _ "$1"
' _ "$DIR/heavy-lock.sh"
st=$?
set -e
[ "$st" = 0 ] || fail "sigpipe-probe: execve-inherited SIG_IGN expected 0, got $st"
echo "sigpipe-probe ok"

echo "test: run_with_sigpipe_dfl falls back to perl without python3 and reports unresettable SIG_IGN"
if command -v perl >/dev/null 2>&1; then
  perl_bin_dir="$HEAVY_LOCK_DIR/perl-only-bin"
  empty_bin_dir="$HEAVY_LOCK_DIR/no-reset-bin"
  (umask 077 && mkdir -p "$perl_bin_dir" "$empty_bin_dir")
  ln -s "$(command -v perl)" "$perl_bin_dir/perl"
  ln -s "${BASH:-$(command -v bash)}" "$perl_bin_dir/bash"
  ln -s "${BASH:-$(command -v bash)}" "$empty_bin_dir/bash"

  # Exercise the actual run_with_sigpipe_dfl and can_test_sigpipe_dfl helpers
  # under execve-inherited SIG_IGN with python3 removed from PATH.
  set +e
  (
    export -f run_with_sigpipe_dfl can_test_sigpipe_dfl
    "${BASH:-bash}" -c '
      trap "" PIPE
      exec "${BASH:-bash}" -c '\''
        PATH="$1"
        if command -v python3 >/dev/null 2>&1; then
          exit 91
        fi
        can_test_sigpipe_dfl
      '\'' _ "$1"
    ' _ "$perl_bin_dir"
  )
  st=$?
  set -e
  [ "$st" = 0 ] || fail "sigpipe-perl-fallback: perl failed to reset inherited SIG_IGN (rc=$st)"

  # Under inherited SIG_IGN with neither python3 nor perl on PATH, can_test_sigpipe_dfl
  # must return non-zero so default-SIGPIPE tests explicitly skip instead of false-failing.
  set +e
  (
    export -f run_with_sigpipe_dfl can_test_sigpipe_dfl
    "${BASH:-bash}" -c '
      trap "" PIPE
      exec "${BASH:-bash}" -c '\''
        PATH="$1"
        if command -v python3 >/dev/null 2>&1 || command -v perl >/dev/null 2>&1; then
          exit 92
        fi
        ! can_test_sigpipe_dfl
      '\'' _ "$1"
    ' _ "$empty_bin_dir"
  )
  st=$?
  set -e
  [ "$st" = 0 ] || fail "sigpipe-no-reset-probe: expected unresettable SIG_IGN detection (rc=$st)"
  echo "sigpipe-perl-fallback ok"
fi

# Single-cancellation-per-process regression: a foreground payload spending
# longer than the rescan intervals (200ms/500ms) in SIGTERM cleanup must
# receive only one SIGTERM (without ignoring later signals), while newly
# spawned descendants discovered on a rescan are still signaled once.
single_term_per_process_and_rescan_new_descendant() {
  local backend="$1"
  local logdir ready cleaned countf wrapper_pid st
  local r_ready p_countf c_countf c_rcf r_pid
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  # 1. Foreground process with >500ms cleanup (spanning both i=4 and i=10 rescans)
  #    aborts with exit 99 if it ever receives a second SIGTERM.
  ready="$logdir/single-term.ready"
  cleaned="$logdir/single-term.cleaned"
  countf="$logdir/single-term.count"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      run_heavy vrt python3 -c '\''
import signal, sys, time
ready, cleaned, countf = sys.argv[1:4]
terms = [0]
def handle_term(signum, frame):
    terms[0] += 1
    with open(countf, "w") as f:
        f.write(str(terms[0]) + "\n")
    if terms[0] > 1:
        sys.exit(99)
    deadline = time.monotonic() + 0.55
    while time.monotonic() < deadline:
        time.sleep(0.02)
    with open(cleaned, "w") as f:
        f.write("cleaned\n")
    sys.exit(0)
signal.signal(signal.SIGTERM, handle_term)
with open(ready, "w") as f:
    f.write("ready\n")
while True:
    time.sleep(1)
'\'' "$2" "$3" "$4"
    ' _ "$DIR/heavy-lock.sh" "$ready" "$cleaned" "$countf" \
    >"$logdir/single-term.out" 2>"$logdir/single-term.err" &
  wrapper_pid=$!
  trial_pid="$wrapper_pid"
  wait_for "$ready" ready || fail "single-term ($backend): payload did not start"
  kill -s TERM "$wrapper_pid"
  set +e
  wait "$wrapper_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || fail "single-term ($backend): wrapper expected 143, got $st"
  [ "$(cat "$countf" 2>/dev/null || true)" = "1" ] \
    || fail "single-term ($backend): expected exactly 1 SIGTERM, got '$(cat "$countf" 2>/dev/null || true)'"
  [ "$(cat "$cleaned" 2>/dev/null || true)" = "cleaned" ] \
    || fail "single-term ($backend): payload cleanup did not complete"
  ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 \
    && fail "single-term ($backend): leftover ticket"

  # 2. Newly spawned descendant discovered on rescan is signaled once while
  #    the parent still receives only one SIGTERM.
  r_ready="$logdir/rescan.ready"
  p_countf="$logdir/rescan-parent.count"
  c_countf="$logdir/rescan-child.count"
  c_rcf="$logdir/rescan-child.rc"
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      run_heavy vrt python3 -c '\''
import signal, subprocess, sys, time
ready, p_countf, c_countf, c_rcf = sys.argv[1:5]
terms = [0]
child_code = """
import signal, sys, time
c_countf = sys.argv[1]
t0 = time.monotonic()
cterms = [0]
def on_term(signum, frame):
    cterms[0] += 1
    with open(c_countf, "w") as f:
        f.write(str(cterms[0]) + "\\n")
    if cterms[0] > 1:
        sys.exit(98)
    wait_s = 0.35 if (time.monotonic() - t0) < 0.30 else 0.12
    end = time.monotonic() + wait_s
    while time.monotonic() < end:
        time.sleep(0.02)
    sys.exit(0)
signal.signal(signal.SIGTERM, on_term)
end = time.monotonic() + 3.0
while time.monotonic() < end:
    time.sleep(0.05)
sys.exit(97)
"""
def handle_term(signum, frame):
    terms[0] += 1
    with open(p_countf, "w") as f:
        f.write(str(terms[0]) + "\n")
    if terms[0] > 1:
        sys.exit(99)
    time.sleep(0.05)
    proc = subprocess.Popen([sys.executable, "-c", child_code, c_countf])
    try:
        rc = proc.wait(timeout=2.0)
    except subprocess.TimeoutExpired:
        proc.kill()
        rc = 96
    with open(c_rcf, "w") as f:
        f.write(str(rc) + "\n")
    sys.exit(0)
signal.signal(signal.SIGTERM, handle_term)
with open(ready, "w") as f:
    f.write("ready\n")
while True:
    time.sleep(1)
'\'' "$2" "$3" "$4" "$5"
    ' _ "$DIR/heavy-lock.sh" "$r_ready" "$p_countf" "$c_countf" "$c_rcf" \
    >"$logdir/rescan.out" 2>"$logdir/rescan.err" &
  r_pid=$!
  trial_pid="$r_pid"
  wait_for "$r_ready" ready || fail "single-term-rescan ($backend): payload did not start"
  kill -s TERM "$r_pid"
  set +e
  wait "$r_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || fail "single-term-rescan ($backend): wrapper expected 143, got $st"
  [ "$(cat "$p_countf" 2>/dev/null || true)" = "1" ] \
    || fail "single-term-rescan ($backend): parent expected 1 SIGTERM, got '$(cat "$p_countf" 2>/dev/null || true)'"
  [ "$(cat "$c_countf" 2>/dev/null || true)" = "1" ] \
    || fail "single-term-rescan ($backend): new child expected 1 SIGTERM, got '$(cat "$c_countf" 2>/dev/null || true)'"
  [ "$(cat "$c_rcf" 2>/dev/null || true)" = "0" ] \
    || fail "single-term-rescan ($backend): new child expected rc 0, got '$(cat "$c_rcf" 2>/dev/null || true)'"
  ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 \
    && fail "single-term-rescan ($backend): leftover ticket"

  echo "single-term ($backend) ok"
}

echo "test: cancellation forwards a single SIGTERM per process and still signals newly spawned descendants once"
if command -v python3 >/dev/null 2>&1; then
  if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
    single_term_per_process_and_rescan_new_descendant flock
  fi
  single_term_per_process_and_rescan_new_descendant python3
fi

# Incompatible flock fallback regression: if an older or third-party flock
# (such as discoteq/flock 0.2.3 on macOS PATH) rejects --close/-E or does not
# honor -E 75 on contention, HEAVY_LOCK_BACKEND=auto must detect that via its
# capability probe and fall back cleanly to python3.
incompatible_flock_falls_back_to_python3() {
  local logdir fakebin fakebin2 lockf holder_pid next_pid st
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fakebin="$HEAVY_LOCK_DIR/fakebin-discoteq"
  fakebin2="$HEAVY_LOCK_DIR/fakebin-wrong-exit"
  (umask 077 && mkdir -p "$logdir" "$fakebin" "$fakebin2")

  # Fake 1: rejects --close and -E (mimics discoteq/flock 0.2.3).
  cat > "$fakebin/flock" <<'EOF'
#!/usr/bin/env bash
for arg in "$@"; do
  case "$arg" in
    --close|-E)
      echo "flock: unrecognized option '$arg'" >&2
      exit 64
      ;;
  esac
done
exit 64
EOF
  chmod 700 "$fakebin/flock"

  # Fake 2: accepts unlocked call (exit 0) but ignores -E 75 on contention (returns 1).
  cat > "$fakebin2/flock" <<'EOF'
#!/usr/bin/env bash
nonblock=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -n) nonblock=1; shift ;;
    -E) shift 2 ;;
    --close) shift ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
lockfile="$1"
shift
if [ "$nonblock" = 1 ]; then
  if [ -e "${lockfile}.held" ]; then
    exit 1
  fi
  exec -- "$@"
fi
: > "${lockfile}.held"
st=0
"$@" || st=$?
rm -f "${lockfile}.held"
exit "$st"
EOF
  chmod 700 "$fakebin2/flock"

  # 1. discoteq-like flock on PATH -> auto falls back to python3 for run_heavy.
  PATH="$fakebin:$PATH" HEAVY_LOCK_BACKEND=auto HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c 'source "$1"; run_heavy node true' _ "$DIR/heavy-lock.sh" \
    >"$logdir/discoteq.out" 2>"$logdir/discoteq.err" \
    || fail "flock-fallback: run_heavy failed with discoteq-like flock: $(cat "$logdir/discoteq.err")"
  grep -q "unrecognized option" "$logdir/discoteq.err" \
    && fail "flock-fallback: fake flock error leaked to stderr"

  # 2. Contended heavy_with_lock try returns 75 under auto fallback, and queued
  #    run_heavy vrt waits for the holder then completes cleanly.
  lockf="$HEAVY_LOCK_DIR/fallback-try.lock"
  PATH="$fakebin:$PATH" HEAVY_LOCK_BACKEND=auto HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      heavy_with_lock block "$2" "${BASH:-bash}" -c '\''
        printf held > "$1"
        sleep 2
      '\'' _ "$3"
    ' _ "$DIR/heavy-lock.sh" "$lockf" "$logdir/try-held" \
    >"$logdir/try-h.out" 2>"$logdir/try-h.err" &
  holder_pid=$!
  track "$holder_pid"
  wait_for "$logdir/try-held" held || fail "flock-fallback: holder did not acquire lock"
  set +e
  PATH="$fakebin:$PATH" HEAVY_LOCK_BACKEND=auto HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c 'source "$1"; heavy_with_lock try "$2" true' _ "$DIR/heavy-lock.sh" "$lockf" \
    >"$logdir/try-c.out" 2>"$logdir/try-c.err"
  st=$?
  set -e
  [ "$st" = 75 ] || fail "flock-fallback: contended try expected 75, got $st"
  wait "$holder_pid" || fail "flock-fallback: holder failed"

  PATH="$fakebin:$PATH" HEAVY_LOCK_BACKEND=auto HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      run_heavy vrt "${BASH:-bash}" -c '\''printf h > "$1"; sleep 1'\'' _ "$2"
    ' _ "$DIR/heavy-lock.sh" "$logdir/vrt-h" \
    >"$logdir/vrt-h.out" 2>"$logdir/vrt-h.err" &
  holder_pid=$!
  track "$holder_pid"
  wait_for "$logdir/vrt-h" h || fail "flock-fallback: vrt holder did not start"
  PATH="$fakebin:$PATH" HEAVY_LOCK_BACKEND=auto HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      run_heavy vrt "${BASH:-bash}" -c '\''printf n > "$1"'\'' _ "$2"
    ' _ "$DIR/heavy-lock.sh" "$logdir/vrt-n" \
    >"$logdir/vrt-n.out" 2>"$logdir/vrt-n.err" &
  next_pid=$!
  track "$next_pid"
  wait "$holder_pid" || fail "flock-fallback: vrt holder exited non-zero"
  wait "$next_pid" || fail "flock-fallback: vrt queued waiter exited non-zero"
  [ "$(cat "$logdir/vrt-n" 2>/dev/null || true)" = "n" ] \
    || fail "flock-fallback: vrt queued waiter did not run"

  # 3. Fake flock that accepts flags unlocked but returns 1 instead of 75 on
  #    contention is also rejected by the probe and falls back to python3.
  PATH="$fakebin2:$PATH" HEAVY_LOCK_BACKEND=auto HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      run_heavy node true
      [ "${HEAVY_FLOCK_PROBE_OK:-unset}" = "0" ]
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/wrong-exit.out" 2>"$logdir/wrong-exit.err" \
    || fail "flock-fallback: wrong-exit fake flock was not rejected by probe"

  # 4. No leftover flock-probe.* files in lock dir.
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "flock-fallback: leftover flock-probe.* file in lock dir"

  echo "flock-fallback ok"
}

echo "test: incompatible flock on PATH falls back cleanly to python3 under auto"
if command -v python3 >/dev/null 2>&1; then
  incompatible_flock_falls_back_to_python3
fi

# Bounded probe timeout + interrupt cleanup regression:
# 1. A fake flock that hangs on the contended -n probe (or unlocked probe) with
#    a SIGTERM-ignoring sleeper child must be terminated (TERM then KILL) within
#    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS, leave zero leaked descendants and
#    zero flock-probe.* files, and fall back cleanly to python3.
# 2. Sending SIGTERM to an invoking shell while a flock probe is blocked must
#    clean up both the flock-probe.* file and the probe process tree.
hanging_and_interrupted_flock_probe_cleanup() {
  local logdir fake_contend fake_unlock fake_block
  local hang_flock_pid hang_child_pid hang_fg_pid unlock_flock_pid unlock_child_pid unlock_fg_pid
  local int_flock_pid int_child_pid int_fg_pid invoke_pid trap_log st t0 t1 elapsed
  local deadline found_probe
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fake_contend="$HEAVY_LOCK_DIR/fakebin-hang-contend"
  fake_unlock="$HEAVY_LOCK_DIR/fakebin-hang-unlock"
  fake_block="$HEAVY_LOCK_DIR/fakebin-block-term"
  (umask 077 && mkdir -p "$logdir" "$fake_contend" "$fake_unlock" "$fake_block")

  # Fake A: accepts unlocked probe, hangs forever on contended -n with a
  # SIGTERM-ignoring child sleeper and a tracked foreground sleeper to verify
  # TERM then KILL tree cleanup across every spawned descendant.
  cat > "$fake_contend/flock" <<'EOF'
#!/usr/bin/env bash
nonblock=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -n) nonblock=1; shift ;;
    -E) shift 2 ;;
    --close) shift ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
if [ "$nonblock" = 1 ]; then
  if [ -e "${HEAVY_TEST_CONTEND_HELD}" ]; then
    printf '%s\n' "$$" > "${HEAVY_TEST_HANG_FLOCK_PID}"
    bash -c 'trap "" TERM; exec sleep 30' >/dev/null 2>&1 &
    printf '%s\n' "$!" > "${HEAVY_TEST_HANG_CHILD_PID}"
    sleep 30 >/dev/null 2>&1 &
    fg_sleep=$!
    printf '%s\n' "$fg_sleep" > "${HEAVY_TEST_HANG_FG_PID}"
    wait "$fg_sleep"
    exit 1
  fi
  exec -- "$@"
fi
: > "${HEAVY_TEST_CONTEND_HELD}"
st=0
"$@" || st=$?
rm -f "${HEAVY_TEST_CONTEND_HELD}"
exit "$st"
EOF
  chmod 700 "$fake_contend/flock"

  # Fake B: hangs immediately on the unlocked probe with tracked sleepers.
  cat > "$fake_unlock/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" > "${HEAVY_TEST_UNLOCK_FLOCK_PID}"
sleep 30 >/dev/null 2>&1 &
printf '%s\n' "$!" > "${HEAVY_TEST_UNLOCK_CHILD_PID}"
sleep 30 >/dev/null 2>&1 &
fg_sleep=$!
printf '%s\n' "$fg_sleep" > "${HEAVY_TEST_UNLOCK_FG_PID}"
wait "$fg_sleep"
exit 1
EOF
  chmod 700 "$fake_unlock/flock"

  # Fake C: blocks on probe, records all PIDs and readiness for mid-probe SIGTERM.
  cat > "$fake_block/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" > "${HEAVY_TEST_INT_FLOCK_PID}"
bash -c 'trap "" TERM; exec sleep 30' >/dev/null 2>&1 &
printf '%s\n' "$!" > "${HEAVY_TEST_INT_CHILD_PID}"
sleep 30 >/dev/null 2>&1 &
fg_sleep=$!
printf '%s\n' "$fg_sleep" > "${HEAVY_TEST_INT_FG_PID}"
printf 'blocked\n' > "${HEAVY_TEST_INT_READY}"
wait "$fg_sleep"
exit 1
EOF
  chmod 700 "$fake_block/flock"

  # 1. Contended-branch hang times out within bound, kills TERM-ignoring child,
  #    removes flock-probe.*, preserves caller traps, and falls back to python3.
  trap_log="$logdir/caller-traps.log"
  : > "$trap_log"
  t0=$(date +%s)
  PATH="$fake_contend:$PATH" \
    HEAVY_LOCK_BACKEND=auto \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=1 \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_CONTEND_HELD="$logdir/contend.held" \
    HEAVY_TEST_HANG_FLOCK_PID="$logdir/hang-flock.pid" \
    HEAVY_TEST_HANG_CHILD_PID="$logdir/hang-child.pid" \
    HEAVY_TEST_HANG_FG_PID="$logdir/hang-fg.pid" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      log="$2"
      trap "printf CALLER_EXIT: >> \"$log\"" EXIT
      trap "printf CALLER_TERM: >> \"$log\"" TERM
      run_heavy node true
      [ "${HEAVY_FLOCK_PROBE_OK:-unset}" = "0" ]
      case "$(trap -p TERM || true)" in
        *CALLER_TERM:*) ;;
        *) exit 92 ;;
      esac
    ' _ "$DIR/heavy-lock.sh" "$trap_log" \
    >"$logdir/hang-contend.out" 2>"$logdir/hang-contend.err" \
    || fail "flock-probe-hang: contended hang did not fall back to python3: $(cat "$logdir/hang-contend.err")"
  t1=$(date +%s)
  elapsed=$((t1 - t0))
  [ "$elapsed" -le 6 ] || fail "flock-probe-hang: contended hang took ${elapsed}s (>6s)"
  [ "$(cat "$trap_log")" = "CALLER_EXIT:" ] \
    || fail "flock-probe-hang: caller EXIT trap was clobbered: $(cat "$trap_log")"

  hang_flock_pid="$(tr -cd '0-9' < "$logdir/hang-flock.pid")"
  hang_child_pid="$(tr -cd '0-9' < "$logdir/hang-child.pid")"
  hang_fg_pid="$(tr -cd '0-9' < "$logdir/hang-fg.pid")"
  [ -n "$hang_flock_pid" ] || fail "flock-probe-hang: contended fake flock never ran"
  [ -n "$hang_child_pid" ] || fail "flock-probe-hang: contended fake child never spawned"
  [ -n "$hang_fg_pid" ] || fail "flock-probe-hang: contended foreground sleeper never spawned"
  track_pid_only "$hang_flock_pid"
  track_pid_only "$hang_child_pid"
  track_pid_only "$hang_fg_pid"
  process_gone "$hang_flock_pid" || fail "flock-probe-hang: leaked fake flock pid $hang_flock_pid"
  process_gone "$hang_child_pid" || fail "flock-probe-hang: leaked SIGTERM-ignoring child pid $hang_child_pid"
  process_gone "$hang_fg_pid" || fail "flock-probe-hang: leaked foreground sleeper pid $hang_fg_pid"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "flock-probe-hang: leftover flock-probe.* after contended timeout"

  # 2. Unlocked-branch hang times out within bound, cleans descendants, and falls back.
  t0=$(date +%s)
  PATH="$fake_unlock:$PATH" \
    HEAVY_LOCK_BACKEND=auto \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=1 \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_UNLOCK_FLOCK_PID="$logdir/unlock-flock.pid" \
    HEAVY_TEST_UNLOCK_CHILD_PID="$logdir/unlock-child.pid" \
    HEAVY_TEST_UNLOCK_FG_PID="$logdir/unlock-fg.pid" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      run_heavy node true
      [ "${HEAVY_FLOCK_PROBE_OK:-unset}" = "0" ]
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/hang-unlock.out" 2>"$logdir/hang-unlock.err" \
    || fail "flock-probe-hang: unlocked hang did not fall back to python3: $(cat "$logdir/hang-unlock.err")"
  t1=$(date +%s)
  elapsed=$((t1 - t0))
  [ "$elapsed" -le 6 ] || fail "flock-probe-hang: unlocked hang took ${elapsed}s (>6s)"

  unlock_flock_pid="$(tr -cd '0-9' < "$logdir/unlock-flock.pid")"
  unlock_child_pid="$(tr -cd '0-9' < "$logdir/unlock-child.pid")"
  unlock_fg_pid="$(tr -cd '0-9' < "$logdir/unlock-fg.pid")"
  [ -n "$unlock_flock_pid" ] || fail "flock-probe-hang: unlocked fake flock never ran"
  [ -n "$unlock_child_pid" ] || fail "flock-probe-hang: unlocked fake child never spawned"
  [ -n "$unlock_fg_pid" ] || fail "flock-probe-hang: unlocked foreground sleeper never spawned"
  track_pid_only "$unlock_flock_pid"
  track_pid_only "$unlock_child_pid"
  track_pid_only "$unlock_fg_pid"
  process_gone "$unlock_flock_pid" || fail "flock-probe-hang: leaked unlocked fake flock pid $unlock_flock_pid"
  process_gone "$unlock_child_pid" || fail "flock-probe-hang: leaked unlocked child pid $unlock_child_pid"
  process_gone "$unlock_fg_pid" || fail "flock-probe-hang: leaked unlocked foreground sleeper pid $unlock_fg_pid"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "flock-probe-hang: leftover flock-probe.* after unlocked timeout"

  # 3. Direct SIGTERM to invoking shell mid-probe cleans up flock-probe.* and probe tree.
  trap - EXIT
  PATH="$fake_block:$PATH" \
    HEAVY_LOCK_BACKEND=auto \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_INT_FLOCK_PID="$logdir/int-flock.pid" \
    HEAVY_TEST_INT_CHILD_PID="$logdir/int-child.pid" \
    HEAVY_TEST_INT_FG_PID="$logdir/int-fg.pid" \
    HEAVY_TEST_INT_READY="$logdir/int-ready" \
    "${BASH:-bash}" -c 'source "$1"; run_heavy node true' _ "$DIR/heavy-lock.sh" \
    >"$logdir/int.out" 2>"$logdir/int.err" &
  invoke_pid=$!
  trap cleanup EXIT
  trial_pid="$invoke_pid"
  wait_for "$logdir/int-ready" blocked || fail "flock-probe-int: blocked fake flock did not start"
  found_probe=0
  if ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1; then
    found_probe=1
  fi
  [ "$found_probe" -eq 1 ] || fail "flock-probe-int: expected flock-probe.* to exist while blocked"

  int_flock_pid="$(tr -cd '0-9' < "$logdir/int-flock.pid")"
  int_child_pid="$(tr -cd '0-9' < "$logdir/int-child.pid")"
  int_fg_pid="$(tr -cd '0-9' < "$logdir/int-fg.pid")"
  track_pid_only "$int_flock_pid"
  track_pid_only "$int_child_pid"
  track_pid_only "$int_fg_pid"

  kill -s TERM "$invoke_pid"
  set +e
  wait "$invoke_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || fail "flock-probe-int: invoking shell expected 143 on SIGTERM, got $st"

  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "flock-probe-int: residual flock-probe.* file remained after mid-probe SIGTERM"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$int_flock_pid" || ! process_gone "$int_child_pid" || ! process_gone "$int_fg_pid"; do
    if [ "$(date +%s)" -gt "$deadline" ]; then
      fail "flock-probe-int: leaked probe process after mid-probe SIGTERM (flock=$int_flock_pid child=$int_child_pid fg=$int_fg_pid)"
    fi
    sleep 0.05
  done

  echo "flock-probe-watchdog-and-interrupt ok"
}

echo "test: hanging flock probe times out cleanly and mid-probe SIGTERM cleans probe files and tree"
if command -v python3 >/dev/null 2>&1; then
  hanging_and_interrupted_flock_probe_cleanup
fi

# Stale inherited HEAVY_SELF regression: when a parent shell populates
# HEAVY_SELF via an explicit backend (python3) and a subshell enters an auto
# flock probe (via run_heavy or direct heavy_with_lock), sending SIGTERM to the
# subshell mid-probe must kill only the subshell (exit 143, no continuation),
# leave the parent alive to finish normally, and clean up probe files and tree.
subshell_probe_term_does_not_kill_parent() {
  local logdir fake_block parent_pid sub_pid fl_pid ch_pid fg_pid st deadline mode
  local sub_pid_file ready_file fl_pid_file ch_pid_file fg_pid_file sub_rc_file leaked_file parent_ok
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fake_block="$HEAVY_LOCK_DIR/fakebin-subshell-term"
  (umask 077 && mkdir -p "$logdir" "$fake_block")

  cat > "$fake_block/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" > "${HEAVY_TEST_SUB_FLOCK_PID}"
bash -c 'trap "" TERM; exec sleep 30' >/dev/null 2>&1 &
printf '%s\n' "$!" > "${HEAVY_TEST_SUB_CHILD_PID}"
sleep 30 >/dev/null 2>&1 &
fg_sleep=$!
printf '%s\n' "$fg_sleep" > "${HEAVY_TEST_SUB_FG_PID}"
printf 'blocked\n' > "${HEAVY_TEST_SUB_READY}"
wait "$fg_sleep"
exit 1
EOF
  chmod 700 "$fake_block/flock"

  for mode in run_heavy heavy_with_lock; do
    sub_pid_file="$logdir/${mode}-sub.pid"
    ready_file="$logdir/${mode}-ready"
    fl_pid_file="$logdir/${mode}-flock.pid"
    ch_pid_file="$logdir/${mode}-child.pid"
    fg_pid_file="$logdir/${mode}-fg.pid"
    sub_rc_file="$logdir/${mode}-sub.rc"
    leaked_file="$logdir/${mode}-leaked"
    parent_ok="$logdir/${mode}-parent.ok"
    rm -f "$sub_pid_file" "$ready_file" "$fl_pid_file" "$ch_pid_file" "$fg_pid_file" "$sub_rc_file" "$leaked_file" "$parent_ok"

    trap - EXIT
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
      HEAVY_TEST_FAKE_BIN="$fake_block" \
      HEAVY_TEST_SUB_PID_FILE="$sub_pid_file" \
      HEAVY_TEST_SUB_READY="$ready_file" \
      HEAVY_TEST_SUB_FLOCK_PID="$fl_pid_file" \
      HEAVY_TEST_SUB_CHILD_PID="$ch_pid_file" \
      HEAVY_TEST_SUB_FG_PID="$fg_pid_file" \
      HEAVY_TEST_SUB_RC_FILE="$sub_rc_file" \
      HEAVY_TEST_SUB_LEAKED="$leaked_file" \
      HEAVY_TEST_PARENT_OK="$parent_ok" \
      HEAVY_TEST_SUB_MODE="$mode" \
      "${BASH:-bash}" -c '
        set -euo pipefail
        source "$1"
        HEAVY_LOCK_BACKEND=python3 run_heavy node true
        sub_rc=0
        (
          sh -c '\''echo "$PPID"'\'' > "$HEAVY_TEST_SUB_PID_FILE"
          PATH="$HEAVY_TEST_FAKE_BIN:$PATH"
          HEAVY_LOCK_BACKEND=auto
          if [ "$HEAVY_TEST_SUB_MODE" = "run_heavy" ]; then
            run_heavy node true
          else
            heavy_with_lock try "$HEAVY_LOCK_DIR/direct-sub.lock" true
          fi
          printf leaked > "$HEAVY_TEST_SUB_LEAKED"
        ) || sub_rc=$?
        printf "%s\n" "$sub_rc" > "$HEAVY_TEST_SUB_RC_FILE"
        printf survived > "$HEAVY_TEST_PARENT_OK"
      ' _ "$DIR/heavy-lock.sh" \
      >"$logdir/${mode}.out" 2>"$logdir/${mode}.err" &
    parent_pid=$!
    trap cleanup EXIT
    trial_pid="$parent_pid"

    wait_for "$ready_file" blocked || fail "subshell-probe ($mode): blocked fake flock did not start"
    sub_pid="$(tr -cd '0-9' < "$sub_pid_file")"
    fl_pid="$(tr -cd '0-9' < "$fl_pid_file")"
    ch_pid="$(tr -cd '0-9' < "$ch_pid_file")"
    fg_pid="$(tr -cd '0-9' < "$fg_pid_file")"
    [ -n "$sub_pid" ] || fail "subshell-probe ($mode): missing subshell pid"
    [ "$sub_pid" != "$parent_pid" ] || fail "subshell-probe ($mode): expected distinct subshell pid"
    track_pid_only "$fl_pid"
    track_pid_only "$ch_pid"
    track_pid_only "$fg_pid"

    kill -s TERM "$sub_pid"
    set +e
    wait "$parent_pid"
    st=$?
    set -e
    trial_pid=""

    [ "$st" = 0 ] || fail "subshell-probe ($mode): parent died unexpectedly (rc=$st)"
    [ "$(cat "$parent_ok" 2>/dev/null || true)" = "survived" ] \
      || fail "subshell-probe ($mode): parent did not complete after subshell SIGTERM"
    [ "$(cat "$sub_rc_file" 2>/dev/null || true)" = "143" ] \
      || fail "subshell-probe ($mode): expected subshell rc=143, got $(cat "$sub_rc_file" 2>/dev/null || echo missing)"
    [ ! -e "$leaked_file" ] \
      || fail "subshell-probe ($mode): subshell continued executing after probe SIGTERM"
    ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
      && fail "subshell-probe ($mode): residual flock-probe.* file remained"
    deadline=$(( $(date +%s) + 2 ))
    while ! process_gone "$fl_pid" || ! process_gone "$ch_pid" || ! process_gone "$fg_pid"; do
      if [ "$(date +%s)" -gt "$deadline" ]; then
        fail "subshell-probe ($mode): leaked probe process (flock=$fl_pid child=$ch_pid fg=$fg_pid)"
      fi
      sleep 0.05
    done
  done

  echo "subshell-probe-isolation ok"
}

echo "test: mid-probe SIGTERM in a subshell inheriting HEAVY_SELF kills only the subshell"
if command -v python3 >/dev/null 2>&1; then
  subshell_probe_term_does_not_kill_parent
fi

# Probe signal-deferral and startup-interrupt stress regression:
# 1. Signals arriving while HEAVY_FLOCK_PROBE_DEFER_SIGNAL=1 are deferred until
#    heavy_flock_probe_flush_signal, which then removes HEAVY_FLOCK_PROBE_FILE,
#    terminates HEAVY_FLOCK_PROBE_PID (including SIGTERM-ignoring children),
#    and exits 143 without executing post-flush code.
# 2. Caller umask and noclobber (set -C / set +C) are preserved across probes.
# 3. Repeated rapid SIGTERM bursts during probe startup leave zero residual
#    flock-probe.* files and zero surviving fake-flock/sleeper processes.
flock_probe_deferred_signal_and_startup_interrupt_stress() {
  local logdir fake_fail fake_block defer_file defer_child_pid defer_leaked st
  local i p pid_log pid deadline delay start_marker w
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fake_fail="$HEAVY_LOCK_DIR/fakebin-state-fail"
  fake_block="$HEAVY_LOCK_DIR/fakebin-stress-block"
  (umask 077 && mkdir -p "$logdir" "$fake_fail" "$fake_block")

  # 1. Deterministic test of heavy_flock_probe_on_signal deferral + flush.
  defer_file="$HEAVY_LOCK_DIR/flock-probe.defertest"
  defer_leaked="$logdir/defer-leaked"
  set +e
  HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_DEFER_FILE="$defer_file" \
    HEAVY_TEST_DEFER_CHILD_PID="$logdir/defer-child.pid" \
    HEAVY_TEST_DEFER_LEAKED="$defer_leaked" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      heavy_flock_probe_arm_traps 1
      HEAVY_FLOCK_PROBE_SELF_PID="$$"
      # Deliver SIGTERM while deferral is active, before resources are published.
      kill -s TERM "$$"
      [ "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" = "TERM" ]
      (umask 077 && : > "$HEAVY_TEST_DEFER_FILE")
      HEAVY_FLOCK_PROBE_FILE="$HEAVY_TEST_DEFER_FILE"
      bash -c '\''trap "" TERM; exec sleep 30'\'' >/dev/null 2>&1 &
      HEAVY_FLOCK_PROBE_PID=$!
      printf "%s\n" "$HEAVY_FLOCK_PROBE_PID" > "$HEAVY_TEST_DEFER_CHILD_PID"
      heavy_flock_probe_flush_signal
      printf leaked > "$HEAVY_TEST_DEFER_LEAKED"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/defer.out" 2>"$logdir/defer.err"
  st=$?
  set -e
  [ "$st" = 143 ] || fail "flock-probe-defer: expected rc=143 after flush, got $st ($(cat "$logdir/defer.err"))"
  [ ! -e "$defer_leaked" ] || fail "flock-probe-defer: execution continued past flush"
  [ ! -e "$defer_file" ] || fail "flock-probe-defer: deferred flush did not remove probe file"
  defer_child_pid="$(tr -cd '0-9' < "$logdir/defer-child.pid")"
  [ -n "$defer_child_pid" ] || fail "flock-probe-defer: child pid not recorded"
  track_pid_only "$defer_child_pid"
  process_gone "$defer_child_pid" || fail "flock-probe-defer: deferred flush leaked SIGTERM-ignoring child $defer_child_pid"

  # 2. Caller umask and noclobber state (both set -C and set +C) survive probes.
  cat > "$fake_fail/flock" <<'EOF'
#!/usr/bin/env bash
exit 64
EOF
  chmod 700 "$fake_fail/flock"

  HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" PATH="$fake_fail:$PATH" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      umask 0027
      set -C
      heavy_flock_supported "$HEAVY_LOCK_DIR/state1.lock" && exit 91 || true
      [ "$(umask)" = "0027" ] || exit 92
      case "$-" in *C*) ;; *) exit 93 ;; esac
      set +C
      HEAVY_FLOCK_PROBE_BIN=""
      heavy_flock_supported "$HEAVY_LOCK_DIR/state2.lock" && exit 94 || true
      [ "$(umask)" = "0027" ] || exit 95
      case "$-" in *C*) exit 96 ;; *) ;; esac
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/state.out" 2>"$logdir/state.err" \
    || fail "flock-probe-state: caller umask/noclobber was not preserved ($(cat "$logdir/state.err"))"

  # 3. Rapid startup interrupt stress across staggered early SIGTERM delays.
  # Record fake flock, TERM-ignoring background sleeper, AND foreground sleeper
  # in pid_log so no descendant can escape verification.
  cat > "$fake_block/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" >> "${HEAVY_TEST_STRESS_PIDS}"
bash -c 'trap "" TERM; exec sleep 30' >/dev/null 2>&1 &
printf '%s\n' "$!" >> "${HEAVY_TEST_STRESS_PIDS}"
sleep 30 >/dev/null 2>&1 &
fg_sleep=$!
printf '%s\n' "$fg_sleep" >> "${HEAVY_TEST_STRESS_PIDS}"
wait "$fg_sleep"
exit 1
EOF
  chmod 700 "$fake_block/flock"
  pid_log="$logdir/stress-pids.log"
  : > "$pid_log"
  i=0
  for delay in 0.00 0.00 0.01 0.01 0.02 0.02 0.03 0.04 0.06 0.08 0.12 0.16; do
    i=$((i + 1))
    start_marker="$logdir/stress-${i}.started"
    rm -f "$start_marker"
    # Disarm parent EXIT trap across fork so Bash 3.2 background children can
    # never inherit and execute cleanup (which removes HEAVY_LOCK_DIR).
    trap - EXIT
    PATH="$fake_block:$PATH" \
      HEAVY_LOCK_BACKEND=auto \
      HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
      HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      HEAVY_TEST_STRESS_PIDS="$pid_log" \
      HEAVY_TEST_STRESS_START="$start_marker" \
      "${BASH:-bash}" -c '
        source "$1"
        printf started > "$HEAVY_TEST_STRESS_START"
        heavy_flock_supported "$HEAVY_LOCK_DIR/stress.lock" || true
      ' _ "$DIR/heavy-lock.sh" \
      >"$logdir/stress-${i}.out" 2>"$logdir/stress-${i}.err" &
    p=$!
    trap cleanup EXIT
    trial_pid="$p"
    w=0
    while [ "$w" -lt 200 ]; do
      if [ -s "$start_marker" ]; then
        break
      fi
      sleep 0.01
      w=$((w + 1))
    done
    [ -s "$start_marker" ] \
      || fail "flock-probe-stress: trial $i did not enter heavy_flock_supported"
    if [ "$delay" != "0.00" ]; then
      sleep "$delay"
    fi
    kill -s TERM "$p" 2>/dev/null || true
    # Send a second immediate TERM on even iterations to verify cleanup is not aborted mid-way.
    if [ $((i % 2)) -eq 0 ]; then
      kill -s TERM "$p" 2>/dev/null || true
    fi
    set +e
    wait "$p"
    st=$?
    set -e
    trial_pid=""
    [ "$st" -eq 143 ] \
      || fail "flock-probe-stress: trial $i expected rc=143, got $st"
    [ -d "$HEAVY_LOCK_DIR" ] \
      || fail "flock-probe-stress: HEAVY_LOCK_DIR disappeared during trial $i"
    [ -d "$logdir" ] \
      || fail "flock-probe-stress: logdir disappeared during trial $i"
    [ -f "$logdir/stress-${i}.out" ] \
      || fail "flock-probe-stress: missing $logdir/stress-${i}.out after trial $i"
    [ -f "$logdir/stress-${i}.err" ] \
      || fail "flock-probe-stress: missing $logdir/stress-${i}.err after trial $i"
    ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
      && fail "flock-probe-stress: residual flock-probe.* after trial $i"
  done

  [ -d "$HEAVY_LOCK_DIR" ] \
    || fail "flock-probe-stress: HEAVY_LOCK_DIR missing after stress loop"
  [ -d "$logdir" ] \
    || fail "flock-probe-stress: logdir missing after stress loop"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "flock-probe-stress: residual flock-probe.* file after rapid startup SIGTERM burst"
  [ -s "$pid_log" ] \
    || fail "flock-probe-stress: pid log empty (no trial entered fake flock probe)"

  deadline=$(( $(date +%s) + 3 ))
  while read -r pid; do
    pid="$(printf '%s' "$pid" | tr -cd '0-9')"
    [ -n "$pid" ] || continue
    track_pid_only "$pid"
    while ! process_gone "$pid"; do
      if [ "$(date +%s)" -gt "$deadline" ]; then
        fail "flock-probe-stress: leaked probe descendant pid $pid after rapid SIGTERM burst"
      fi
      sleep 0.05
    done
  done < "$pid_log"

  echo "flock-probe-defer-and-stress ok"
}

echo "test: probe signal deferral, caller option preservation, and rapid startup SIGTERM stress"
flock_probe_deferred_signal_and_startup_interrupt_stress

# Build a restricted PATH directory containing standard POSIX utilities needed
# by heavy-lock.sh while omitting every command listed in mask_list.
make_masked_path_dir() {
  local dest="$1" mask_list="$2" cmd resolved
  (umask 077 && mkdir -p "$dest")
  for cmd in \
    bash sh ps pgrep sleep date mktemp rm mkdir chmod cat tr ls kill env uname \
    dirname pwd grep stat id mv ln flock setsid python3 perl df awk sed head \
    tail wc sort find basename cut readlink true false; do
    case " ${mask_list} " in
      *" ${cmd} "*) continue ;;
    esac
    resolved="$(command -v "$cmd" 2>/dev/null || true)"
    if [ -n "$resolved" ] && [ -x "$resolved" ] && [ ! -e "$dest/$cmd" ]; then
      ln -s "$resolved" "$dest/$cmd" 2>/dev/null || true
    fi
  done
}

# Regression: reparented PID-1 orphan (double-forked TERM-ignoring sleeper whose
# intermediate parent exits before timeout or SIGTERM) is terminated across all
# available isolated probe launchers (setsid, python3, perl).
reparented_orphan_double_fork_isolation_matrix() {
  local logdir fake_hang fake_term launcher mask_list bin_dir test_path
  local mid_pid orphan_pid fl_pid fg_pid invoke_pid st deadline ran=0
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fake_hang="$HEAVY_LOCK_DIR/fakebin-orphan-hang"
  fake_term="$HEAVY_LOCK_DIR/fakebin-orphan-term"
  (umask 077 && mkdir -p "$logdir" "$fake_hang" "$fake_term")

  cat > "$fake_hang/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" > "${HEAVY_TEST_ORPHAN_FLOCK_PID}"
# Spawn intermediate child that forks a TERM-ignoring sleeper and exits
# immediately, reparenting the sleeper before the probe timeout fires.
bash -c '
  printf "%s\n" "$$" > "$1"
  bash -c '\''trap "" TERM; exec sleep 30'\'' </dev/null >/dev/null 2>&1 &
  printf "%s\n" "$!" > "$2"
  exit 0
' _ "${HEAVY_TEST_ORPHAN_MID_PID}" "${HEAVY_TEST_ORPHAN_PID}" </dev/null >/dev/null 2>&1
sleep 30 >/dev/null 2>&1 &
fg_sleep=$!
printf '%s\n' "$fg_sleep" > "${HEAVY_TEST_ORPHAN_FG_PID}"
wait "$fg_sleep"
exit 1
EOF
  chmod 700 "$fake_hang/flock"

  cat > "$fake_term/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" > "${HEAVY_TEST_ORPHAN_FLOCK_PID}"
bash -c '
  printf "%s\n" "$$" > "$1"
  bash -c '\''trap "" TERM; exec sleep 30'\'' </dev/null >/dev/null 2>&1 &
  printf "%s\n" "$!" > "$2"
  exit 0
' _ "${HEAVY_TEST_ORPHAN_MID_PID}" "${HEAVY_TEST_ORPHAN_PID}" </dev/null >/dev/null 2>&1
sleep 30 >/dev/null 2>&1 &
fg_sleep=$!
printf '%s\n' "$fg_sleep" > "${HEAVY_TEST_ORPHAN_FG_PID}"
printf 'ready\n' > "${HEAVY_TEST_ORPHAN_READY}"
wait "$fg_sleep"
exit 1
EOF
  chmod 700 "$fake_term/flock"

  for launcher in setsid python3 perl; do
    command -v "$launcher" >/dev/null 2>&1 || continue
    case "$launcher" in
      setsid) mask_list="" ;;
      python3) mask_list="setsid" ;;
      perl) mask_list="setsid python3" ;;
    esac
    bin_dir="$HEAVY_LOCK_DIR/bin-${launcher}"
    make_masked_path_dir "$bin_dir" "$mask_list"
    test_path="$bin_dir"
    ran=$((ran + 1))

    # 1. Watchdog timeout with pre-reparented TERM-ignoring orphan.
    rm -f "$logdir/${launcher}-t-flock.pid" "$logdir/${launcher}-t-mid.pid" \
      "$logdir/${launcher}-t-orphan.pid" "$logdir/${launcher}-t-fg.pid"
    PATH="$fake_hang:$test_path" \
      HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=1 \
      HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      HEAVY_TEST_ORPHAN_FLOCK_PID="$logdir/${launcher}-t-flock.pid" \
      HEAVY_TEST_ORPHAN_MID_PID="$logdir/${launcher}-t-mid.pid" \
      HEAVY_TEST_ORPHAN_PID="$logdir/${launcher}-t-orphan.pid" \
      HEAVY_TEST_ORPHAN_FG_PID="$logdir/${launcher}-t-fg.pid" \
      "${BASH:-bash}" -c '
        set -euo pipefail
        source "$1"
        if heavy_flock_supported "$HEAVY_LOCK_DIR/orphan-timeout.lock"; then
          exit 91
        fi
        [ "${HEAVY_FLOCK_PROBE_OK:-unset}" = "0" ]
      ' _ "$DIR/heavy-lock.sh" \
      >"$logdir/${launcher}-t.out" 2>"$logdir/${launcher}-t.err" \
      || fail "reparented-orphan ($launcher timeout): probe failed unexpectedly: $(cat "$logdir/${launcher}-t.err")"

    fl_pid="$(tr -cd '0-9' < "$logdir/${launcher}-t-flock.pid")"
    mid_pid="$(tr -cd '0-9' < "$logdir/${launcher}-t-mid.pid")"
    orphan_pid="$(tr -cd '0-9' < "$logdir/${launcher}-t-orphan.pid")"
    fg_pid="$(tr -cd '0-9' < "$logdir/${launcher}-t-fg.pid")"
    [ -n "$fl_pid" ] && [ -n "$mid_pid" ] && [ -n "$orphan_pid" ] && [ -n "$fg_pid" ] \
      || fail "reparented-orphan ($launcher timeout): missing recorded PIDs"
    track_pid_only "$fl_pid"
    track_pid_only "$mid_pid"
    track_pid_only "$orphan_pid"
    track_pid_only "$fg_pid"
    process_gone "$mid_pid" || fail "reparented-orphan ($launcher timeout): intermediate child $mid_pid did not exit"
    process_gone "$fl_pid" || fail "reparented-orphan ($launcher timeout): leaked fake flock $fl_pid"
    process_gone "$fg_pid" || fail "reparented-orphan ($launcher timeout): leaked fg sleeper $fg_pid"
    process_gone "$orphan_pid" || fail "reparented-orphan ($launcher timeout): leaked reparented orphan $orphan_pid"
    ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
      && fail "reparented-orphan ($launcher timeout): leftover flock-probe.*"

    # 2. Mid-probe SIGTERM after intermediate parent exited (orphan already reparented).
    rm -f "$logdir/${launcher}-s-flock.pid" "$logdir/${launcher}-s-mid.pid" \
      "$logdir/${launcher}-s-orphan.pid" "$logdir/${launcher}-s-fg.pid" \
      "$logdir/${launcher}-s.ready"
    trap - EXIT
    PATH="$fake_term:$test_path" \
      HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
      HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      HEAVY_TEST_ORPHAN_FLOCK_PID="$logdir/${launcher}-s-flock.pid" \
      HEAVY_TEST_ORPHAN_MID_PID="$logdir/${launcher}-s-mid.pid" \
      HEAVY_TEST_ORPHAN_PID="$logdir/${launcher}-s-orphan.pid" \
      HEAVY_TEST_ORPHAN_FG_PID="$logdir/${launcher}-s-fg.pid" \
      HEAVY_TEST_ORPHAN_READY="$logdir/${launcher}-s.ready" \
      "${BASH:-bash}" -c 'source "$1"; heavy_flock_supported "$HEAVY_LOCK_DIR/orphan-term.lock" || true' _ "$DIR/heavy-lock.sh" \
      >"$logdir/${launcher}-s.out" 2>"$logdir/${launcher}-s.err" &
    invoke_pid=$!
    trap cleanup EXIT
    trial_pid="$invoke_pid"

    wait_for "$logdir/${launcher}-s.ready" ready \
      || fail "reparented-orphan ($launcher term): fake flock did not become ready"
    fl_pid="$(tr -cd '0-9' < "$logdir/${launcher}-s-flock.pid")"
    mid_pid="$(tr -cd '0-9' < "$logdir/${launcher}-s-mid.pid")"
    orphan_pid="$(tr -cd '0-9' < "$logdir/${launcher}-s-orphan.pid")"
    fg_pid="$(tr -cd '0-9' < "$logdir/${launcher}-s-fg.pid")"
    [ -n "$fl_pid" ] && [ -n "$mid_pid" ] && [ -n "$orphan_pid" ] && [ -n "$fg_pid" ] \
      || fail "reparented-orphan ($launcher term): missing recorded PIDs"
    track_pid_only "$fl_pid"
    track_pid_only "$mid_pid"
    track_pid_only "$orphan_pid"
    track_pid_only "$fg_pid"
    process_gone "$mid_pid" \
      || fail "reparented-orphan ($launcher term): intermediate parent $mid_pid still alive before SIGTERM"

    kill -s TERM "$invoke_pid"
    set +e
    wait "$invoke_pid"
    st=$?
    set -e
    trial_pid=""
    [ "$st" = 143 ] || fail "reparented-orphan ($launcher term): expected rc=143, got $st"
    ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
      && fail "reparented-orphan ($launcher term): leftover flock-probe.*"

    deadline=$(( $(date +%s) + 2 ))
    while ! process_gone "$fl_pid" || ! process_gone "$fg_pid" || ! process_gone "$orphan_pid"; do
      if [ "$(date +%s)" -gt "$deadline" ]; then
        fail "reparented-orphan ($launcher term): leaked process (flock=$fl_pid fg=$fg_pid orphan=$orphan_pid)"
      fi
      sleep 0.05
    done
  done

  if [ "$ran" -eq 0 ]; then
    echo "SKIP: reparented-orphan-matrix (no setsid/python3/perl available)"
    return 0
  fi
  echo "reparented-orphan-matrix ($ran launchers) ok"
}

echo "test: double-forked reparented PID-1 orphans are killed across setsid, python3, and perl launchers"
reparented_orphan_double_fork_isolation_matrix

# Regression: compatible fake flock that leaves a reparented TERM-ignoring
# orphan behind and exits 0 has its orphan drained cleanly on BOTH normal
# completion (preserving heavy_flock_supported exit 0) and deferred SIGTERM
# right before normal completion (exiting 143 with zero leaked orphans).
normal_completion_orphan_drain_and_deferred_signal() {
  local logdir fake_compat orphan_pid mid_pid invoke_pid st deadline probe_file
  if ! command -v pgrep >/dev/null 2>&1; then
    echo "SKIP: normal-completion-orphan-drain (pgrep unavailable)"
    return 0
  fi
  if ! command -v setsid >/dev/null 2>&1 \
    && ! command -v python3 >/dev/null 2>&1 \
    && ! command -v perl >/dev/null 2>&1; then
    echo "SKIP: normal-completion-orphan-drain (no PGID isolator available)"
    return 0
  fi
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fake_compat="$HEAVY_LOCK_DIR/fakebin-compat-orphan"
  (umask 077 && mkdir -p "$logdir" "$fake_compat")

  cat > "$fake_compat/flock" <<'EOF'
#!/usr/bin/env bash
nonblock=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -n) nonblock=1; shift ;;
    -E) shift 2 ;;
    --close) shift ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
if [ ! -e "${HEAVY_TEST_COMPAT_SPAWNED}" ]; then
  : > "${HEAVY_TEST_COMPAT_SPAWNED}"
  bash -c '
    printf "%s\n" "$$" > "$1"
    bash -c '\''trap "" TERM; exec sleep 30'\'' </dev/null >/dev/null 2>&1 &
    printf "%s\n" "$!" > "$2"
    exit 0
  ' _ "${HEAVY_TEST_COMPAT_MID_PID}" "${HEAVY_TEST_COMPAT_ORPHAN_PID}" </dev/null >/dev/null 2>&1
  if [ -n "${HEAVY_TEST_COMPAT_SYNC:-}" ]; then
    printf 'orphan_ready\n' > "${HEAVY_TEST_COMPAT_SYNC}"
  fi
fi
if [ "$nonblock" = 1 ]; then
  if [ -e "${HEAVY_TEST_COMPAT_HELD}" ]; then
    exit 75
  fi
  exec -- "$@"
fi
: > "${HEAVY_TEST_COMPAT_HELD}"
st=0
"$@" || st=$?
rm -f "${HEAVY_TEST_COMPAT_HELD}"
exit "$st"
EOF
  chmod 700 "$fake_compat/flock"

  # 1. Normal completion with no signal: preserves exit 0 AND drains orphan.
  PATH="$fake_compat:$PATH" \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=5 \
    HEAVY_TEST_COMPAT_HELD="$logdir/c1.held" \
    HEAVY_TEST_COMPAT_SPAWNED="$logdir/c1.spawned" \
    HEAVY_TEST_COMPAT_MID_PID="$logdir/c1-mid.pid" \
    HEAVY_TEST_COMPAT_ORPHAN_PID="$logdir/c1-orphan.pid" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      heavy_flock_supported "$HEAVY_LOCK_DIR/compat-normal.lock"
      [ "${HEAVY_FLOCK_PROBE_OK:-unset}" = "1" ]
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/c1.out" 2>"$logdir/c1.err" \
    || fail "compat-orphan-normal: expected heavy_flock_supported exit 0: $(cat "$logdir/c1.err")"

  mid_pid="$(tr -cd '0-9' < "$logdir/c1-mid.pid")"
  orphan_pid="$(tr -cd '0-9' < "$logdir/c1-orphan.pid")"
  [ -n "$mid_pid" ] && [ -n "$orphan_pid" ] \
    || fail "compat-orphan-normal: missing recorded PIDs"
  track_pid_only "$mid_pid"
  track_pid_only "$orphan_pid"
  process_gone "$mid_pid" || fail "compat-orphan-normal: intermediate parent $mid_pid did not exit"
  process_gone "$orphan_pid" || fail "compat-orphan-normal: leaked reparented orphan $orphan_pid on normal exit 0"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "compat-orphan-normal: residual flock-probe.* after normal completion"

  # 2. SIGTERM delivered right as compatible fake flock finishes and enters
  #    DONE:0:HOLD (pre-wait): invoking shell exits 143 and drains orphan.
  trap - EXIT
  PATH="$fake_compat:$PATH" \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=5 \
    HEAVY_TEST_COMPAT_HELD="$logdir/c2.held" \
    HEAVY_TEST_COMPAT_SPAWNED="$logdir/c2.spawned" \
    HEAVY_TEST_COMPAT_MID_PID="$logdir/c2-mid.pid" \
    HEAVY_TEST_COMPAT_ORPHAN_PID="$logdir/c2-orphan.pid" \
    HEAVY_TEST_COMPAT_SYNC="$logdir/c2.sync" \
    "${BASH:-bash}" -c '
      source "$1"
      heavy_flock_supported "$HEAVY_LOCK_DIR/compat-term.lock" || true
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/c2.out" 2>"$logdir/c2.err" &
  invoke_pid=$!
  trap cleanup EXIT
  trial_pid="$invoke_pid"

  wait_for "$logdir/c2.sync" orphan_ready \
    || fail "compat-orphan-term: compatible fake flock did not signal orphan_ready"
  kill -s TERM "$invoke_pid" 2>/dev/null || true
  set +e
  wait "$invoke_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || [ "$st" = 0 ] \
    || fail "compat-orphan-term: unexpected exit status $st"
  orphan_pid="$(tr -cd '0-9' < "$logdir/c2-orphan.pid")"
  [ -n "$orphan_pid" ] || fail "compat-orphan-term: missing orphan pid"
  track_pid_only "$orphan_pid"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "compat-orphan-term: residual flock-probe.* after normal/SIGTERM race"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$orphan_pid"; do
    if [ "$(date +%s)" -gt "$deadline" ]; then
      fail "compat-orphan-term: leaked reparented orphan $orphan_pid"
    fi
    sleep 0.05
  done

  # 3. Deterministic deferred-SIGTERM flush before wait while isolated probe
  #    holds a reparented PID-1 orphan: exits exact 143 and drains orphan.
  probe_file="$HEAVY_LOCK_DIR/flock-probe.defer-pgrp"
  cat > "$logdir/c3-hold.sh" <<'EOF'
#!/usr/bin/env bash
bash -c '
  bash -c '\''trap "" TERM; exec sleep 30'\'' </dev/null >/dev/null 2>&1 &
  printf "%s\n" "$!" > "$1"
  exit 0
' _ "$1" </dev/null >/dev/null 2>&1
trap ':' TERM
printf 'ready\n' > "$2"
i=0
while [ "$i" -lt 300 ]; do
  sleep 0.1
  i=$((i + 1))
done
EOF
  chmod 700 "$logdir/c3-hold.sh"
  set +e
  HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_DEFER_PGRP_FILE="$probe_file" \
    HEAVY_TEST_DEFER_PGRP_HOLD="$logdir/c3-hold.sh" \
    HEAVY_TEST_DEFER_PGRP_ORPHAN="$logdir/c3-orphan.pid" \
    HEAVY_TEST_DEFER_PGRP_READY="$logdir/c3.ready" \
    HEAVY_TEST_DEFER_PGRP_LEAKED="$logdir/c3.leaked" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      heavy_flock_probe_arm_traps 1
      HEAVY_FLOCK_PROBE_SELF_PID="$$"
      (umask 077 && : > "$HEAVY_TEST_DEFER_PGRP_FILE")
      HEAVY_FLOCK_PROBE_FILE="$HEAVY_TEST_DEFER_PGRP_FILE"
      if command -v setsid >/dev/null 2>&1; then
        setsid "$HEAVY_TEST_DEFER_PGRP_HOLD" "$HEAVY_TEST_DEFER_PGRP_ORPHAN" "$HEAVY_TEST_DEFER_PGRP_READY" </dev/null >/dev/null 2>&1 &
      elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import os, sys; os.setpgrp(); os.execvp(sys.argv[1], sys.argv[1:])" \
          "$HEAVY_TEST_DEFER_PGRP_HOLD" "$HEAVY_TEST_DEFER_PGRP_ORPHAN" "$HEAVY_TEST_DEFER_PGRP_READY" </dev/null >/dev/null 2>&1 &
      else
        perl -e "setpgrp(0, 0); exec { \$ARGV[0] } @ARGV; exit 127" -- \
          "$HEAVY_TEST_DEFER_PGRP_HOLD" "$HEAVY_TEST_DEFER_PGRP_ORPHAN" "$HEAVY_TEST_DEFER_PGRP_READY" </dev/null >/dev/null 2>&1 &
      fi
      HEAVY_FLOCK_PROBE_PID=$!
      HEAVY_FLOCK_PROBE_ISOLATED_PGRP=1
      w=0
      while [ "$w" -lt 100 ] && [ ! -s "$HEAVY_TEST_DEFER_PGRP_READY" ]; do
        sleep 0.02
        w=$((w + 1))
      done
      [ -s "$HEAVY_TEST_DEFER_PGRP_READY" ]
      # Defer SIGTERM right before normal wait, then flush before clearing handles.
      kill -s TERM "$HEAVY_FLOCK_PROBE_SELF_PID"
      [ "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" = "TERM" ]
      heavy_flock_probe_flush_signal
      printf leaked > "$HEAVY_TEST_DEFER_PGRP_LEAKED"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/c3.out" 2>"$logdir/c3.err"
  st=$?
  set -e
  [ "$st" = 143 ] || fail "compat-orphan-defer: expected exact rc=143, got $st ($(cat "$logdir/c3.err"))"
  [ ! -e "$logdir/c3.leaked" ] || fail "compat-orphan-defer: execution continued past flush"
  [ ! -e "$probe_file" ] || fail "compat-orphan-defer: probe file not removed"
  orphan_pid="$(tr -cd '0-9' < "$logdir/c3-orphan.pid")"
  [ -n "$orphan_pid" ] || fail "compat-orphan-defer: missing orphan pid"
  track_pid_only "$orphan_pid"
  process_gone "$orphan_pid" || fail "compat-orphan-defer: leaked reparented orphan $orphan_pid on deferred flush"

  echo "normal-completion-orphan-drain ok"
}

echo "test: normal probe completion drains reparented orphans and honors deferred SIGTERM"
normal_completion_orphan_drain_and_deferred_signal

# Mid-probe SIGTERM handler preservation regression: when SIGTERM arrives
# during the initial flock capability probe, heavy_flock_probe_finish_signal
# must restore the caller's EXIT/INT/TERM cleanup handlers instead of resetting
# them with `trap - EXIT INT TERM` (so both caller TERM and EXIT handlers run
# on Bash 3.2 and Bash 4+), while still cleaning up probe files and processes.
probe_cancel_preserves_caller_cleanup_handlers() {
  local logdir fake_block invoke_pid st fl_pid ch_pid deadline
  local log_exiting log_nonexiting log_exitonly log_defer log_parent
  local sub_pid_file sub_rc_file parent_ok sub_pid parent_pid probe_file
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  fake_block="$HEAVY_LOCK_DIR/fakebin-probe-handlers"
  (umask 077 && mkdir -p "$logdir" "$fake_block")

  cat > "$fake_block/flock" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" > "${HEAVY_TEST_PH_FLOCK_PID}"
bash -c 'trap "" TERM; exec sleep 30' >/dev/null 2>&1 &
printf '%s\n' "$!" > "${HEAVY_TEST_PH_CHILD_PID}"
printf 'blocked\n' > "${HEAVY_TEST_PH_READY}"
sleep 30
exit 1
EOF
  chmod 700 "$fake_block/flock"

  # 1. Caller TERM (exiting with custom code 42) + EXIT handlers both run.
  log_exiting="$logdir/exiting.log"
  rm -f "$log_exiting" "$logdir/exiting.ready" "$logdir/exiting.fl" "$logdir/exiting.ch"
  trap - EXIT
  PATH="$fake_block:$PATH" \
    HEAVY_LOCK_BACKEND=auto \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_PH_READY="$logdir/exiting.ready" \
    HEAVY_TEST_PH_FLOCK_PID="$logdir/exiting.fl" \
    HEAVY_TEST_PH_CHILD_PID="$logdir/exiting.ch" \
    HEAVY_TEST_PH_LOG="$log_exiting" \
    "${BASH:-bash}" -c '
      source "$1"
      trap '\''printf "CALLER_EXIT:" >> "$HEAVY_TEST_PH_LOG"'\'' EXIT
      trap '\''printf "CALLER_TERM:" >> "$HEAVY_TEST_PH_LOG"; exit 42'\'' TERM
      run_heavy node true
      printf "CONTINUED:" >> "$HEAVY_TEST_PH_LOG"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/exiting.out" 2>"$logdir/exiting.err" &
  invoke_pid=$!
  trap cleanup EXIT
  trial_pid="$invoke_pid"
  wait_for "$logdir/exiting.ready" blocked || fail "probe-handlers (exiting): blocked fake flock did not start"
  fl_pid="$(tr -cd '0-9' < "$logdir/exiting.fl")"
  ch_pid="$(tr -cd '0-9' < "$logdir/exiting.ch")"
  track_pid_only "$fl_pid"
  track_pid_only "$ch_pid"
  kill -s TERM "$invoke_pid"
  set +e
  wait "$invoke_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 42 ] || fail "probe-handlers (exiting): expected exit 42, got $st ($(cat "$logdir/exiting.err"))"
  [ "$(cat "$log_exiting" 2>/dev/null || true)" = "CALLER_TERM:CALLER_EXIT:" ] \
    || fail "probe-handlers (exiting): expected CALLER_TERM:CALLER_EXIT:, got '$(cat "$log_exiting" 2>/dev/null || true)'"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "probe-handlers (exiting): residual flock-probe.* file remained"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$fl_pid" || ! process_gone "$ch_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] \
      && fail "probe-handlers (exiting): leaked probe process (flock=$fl_pid child=$ch_pid)"
    sleep 0.05
  done

  # 2. Caller non-exiting TERM + EXIT handlers both run and probe cancels with 143.
  log_nonexiting="$logdir/nonexiting.log"
  rm -f "$log_nonexiting" "$logdir/nonexiting.ready" "$logdir/nonexiting.fl" "$logdir/nonexiting.ch"
  trap - EXIT
  PATH="$fake_block:$PATH" \
    HEAVY_LOCK_BACKEND=auto \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_PH_READY="$logdir/nonexiting.ready" \
    HEAVY_TEST_PH_FLOCK_PID="$logdir/nonexiting.fl" \
    HEAVY_TEST_PH_CHILD_PID="$logdir/nonexiting.ch" \
    HEAVY_TEST_PH_LOG="$log_nonexiting" \
    "${BASH:-bash}" -c '
      source "$1"
      trap '\''printf "CALLER_EXIT:" >> "$HEAVY_TEST_PH_LOG"'\'' EXIT
      trap '\''printf "CALLER_TERM:" >> "$HEAVY_TEST_PH_LOG"'\'' TERM
      run_heavy node true
      printf "CONTINUED:" >> "$HEAVY_TEST_PH_LOG"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/nonexiting.out" 2>"$logdir/nonexiting.err" &
  invoke_pid=$!
  trap cleanup EXIT
  trial_pid="$invoke_pid"
  wait_for "$logdir/nonexiting.ready" blocked || fail "probe-handlers (nonexiting): blocked fake flock did not start"
  fl_pid="$(tr -cd '0-9' < "$logdir/nonexiting.fl")"
  ch_pid="$(tr -cd '0-9' < "$logdir/nonexiting.ch")"
  track_pid_only "$fl_pid"
  track_pid_only "$ch_pid"
  kill -s TERM "$invoke_pid"
  set +e
  wait "$invoke_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || fail "probe-handlers (nonexiting): expected exit 143, got $st ($(cat "$logdir/nonexiting.err"))"
  [ "$(cat "$log_nonexiting" 2>/dev/null || true)" = "CALLER_TERM:CALLER_EXIT:" ] \
    || fail "probe-handlers (nonexiting): expected CALLER_TERM:CALLER_EXIT:, got '$(cat "$log_nonexiting" 2>/dev/null || true)'"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "probe-handlers (nonexiting): residual flock-probe.* file remained"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$fl_pid" || ! process_gone "$ch_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] \
      && fail "probe-handlers (nonexiting): leaked probe process (flock=$fl_pid child=$ch_pid)"
    sleep 0.05
  done

  # 3. Caller EXIT-only handler (no TERM handler) runs on mid-probe SIGTERM.
  log_exitonly="$logdir/exitonly.log"
  rm -f "$log_exitonly" "$logdir/exitonly.ready" "$logdir/exitonly.fl" "$logdir/exitonly.ch"
  trap - EXIT
  PATH="$fake_block:$PATH" \
    HEAVY_LOCK_BACKEND=auto \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
    HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_PH_READY="$logdir/exitonly.ready" \
    HEAVY_TEST_PH_FLOCK_PID="$logdir/exitonly.fl" \
    HEAVY_TEST_PH_CHILD_PID="$logdir/exitonly.ch" \
    HEAVY_TEST_PH_LOG="$log_exitonly" \
    "${BASH:-bash}" -c '
      source "$1"
      trap '\''printf "CALLER_EXIT:" >> "$HEAVY_TEST_PH_LOG"'\'' EXIT
      run_heavy node true
      printf "CONTINUED:" >> "$HEAVY_TEST_PH_LOG"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/exitonly.out" 2>"$logdir/exitonly.err" &
  invoke_pid=$!
  trap cleanup EXIT
  trial_pid="$invoke_pid"
  wait_for "$logdir/exitonly.ready" blocked || fail "probe-handlers (exitonly): blocked fake flock did not start"
  fl_pid="$(tr -cd '0-9' < "$logdir/exitonly.fl")"
  ch_pid="$(tr -cd '0-9' < "$logdir/exitonly.ch")"
  track_pid_only "$fl_pid"
  track_pid_only "$ch_pid"
  kill -s TERM "$invoke_pid"
  set +e
  wait "$invoke_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || fail "probe-handlers (exitonly): expected exit 143, got $st ($(cat "$logdir/exitonly.err"))"
  [ "$(cat "$log_exitonly" 2>/dev/null || true)" = "CALLER_EXIT:" ] \
    || fail "probe-handlers (exitonly): expected CALLER_EXIT:, got '$(cat "$log_exitonly" 2>/dev/null || true)'"
  ls "$HEAVY_LOCK_DIR"/flock-probe.* >/dev/null 2>&1 \
    && fail "probe-handlers (exitonly): residual flock-probe.* file remained"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$fl_pid" || ! process_gone "$ch_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] \
      && fail "probe-handlers (exitonly): leaked probe process (flock=$fl_pid child=$ch_pid)"
    sleep 0.05
  done

  # 4. Deferred SIGTERM flushed via heavy_flock_probe_flush_signal also runs
  #    both caller TERM and EXIT handlers and removes the probe file.
  log_defer="$logdir/defer-handlers.log"
  probe_file="$HEAVY_LOCK_DIR/flock-probe.deferhandlers"
  rm -f "$log_defer" "$probe_file"
  set +e
  HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_PH_FILE="$probe_file" \
    HEAVY_TEST_PH_LOG="$log_defer" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      trap '\''printf "CALLER_EXIT:" >> "$HEAVY_TEST_PH_LOG"'\'' EXIT
      trap '\''printf "CALLER_TERM:" >> "$HEAVY_TEST_PH_LOG"; exit 43'\'' TERM
      heavy_flock_probe_arm_traps 1
      HEAVY_FLOCK_PROBE_SELF_PID="$$"
      (umask 077 && : > "$HEAVY_TEST_PH_FILE")
      HEAVY_FLOCK_PROBE_FILE="$HEAVY_TEST_PH_FILE"
      kill -s TERM "$$"
      [ "${HEAVY_FLOCK_PROBE_PENDING_SIG:-}" = "TERM" ]
      heavy_flock_probe_flush_signal
      printf "CONTINUED:" >> "$HEAVY_TEST_PH_LOG"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/defer-handlers.out" 2>"$logdir/defer-handlers.err"
  st=$?
  set -e
  [ "$st" = 43 ] || fail "probe-handlers (defer): expected exit 43, got $st ($(cat "$logdir/defer-handlers.err"))"
  [ "$(cat "$log_defer" 2>/dev/null || true)" = "CALLER_TERM:CALLER_EXIT:" ] \
    || fail "probe-handlers (defer): expected CALLER_TERM:CALLER_EXIT:, got '$(cat "$log_defer" 2>/dev/null || true)'"
  [ ! -e "$probe_file" ] || fail "probe-handlers (defer): probe file was not removed"

  # 5. Subshell without local traps must never run parent's TERM/EXIT handlers
  #    when canceled mid-probe.
  log_parent="$logdir/sub-parent.log"
  sub_pid_file="$logdir/sub-parent.pid"
  sub_rc_file="$logdir/sub-parent.rc"
  parent_ok="$logdir/sub-parent.ok"
  rm -f "$log_parent" "$sub_pid_file" "$sub_rc_file" "$parent_ok" "$logdir/sub-parent.ready" "$logdir/sub-parent.fl" "$logdir/sub-parent.ch"
  trap - EXIT
  HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_LOCK_FLOCK_PROBE_TIMEOUT_SECONDS=30 \
    HEAVY_TEST_FAKE_BIN="$fake_block" \
    HEAVY_TEST_PH_READY="$logdir/sub-parent.ready" \
    HEAVY_TEST_PH_FLOCK_PID="$logdir/sub-parent.fl" \
    HEAVY_TEST_PH_CHILD_PID="$logdir/sub-parent.ch" \
    HEAVY_TEST_PH_LOG="$log_parent" \
    HEAVY_TEST_SUB_PID_FILE="$sub_pid_file" \
    HEAVY_TEST_SUB_RC_FILE="$sub_rc_file" \
    HEAVY_TEST_PARENT_OK="$parent_ok" \
    "${BASH:-bash}" -c '
      set -euo pipefail
      source "$1"
      trap '\''printf "P_EXIT:" >> "$HEAVY_TEST_PH_LOG"'\'' EXIT
      trap '\''printf "P_TERM:" >> "$HEAVY_TEST_PH_LOG"; exit 91'\'' TERM
      sub_rc=0
      (
        sh -c '\''echo "$PPID"'\'' > "$HEAVY_TEST_SUB_PID_FILE"
        PATH="$HEAVY_TEST_FAKE_BIN:$PATH"
        HEAVY_LOCK_BACKEND=auto
        run_heavy node true
      ) || sub_rc=$?
      printf "%s\n" "$sub_rc" > "$HEAVY_TEST_SUB_RC_FILE"
      printf survived > "$HEAVY_TEST_PARENT_OK"
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/sub-parent.out" 2>"$logdir/sub-parent.err" &
  parent_pid=$!
  trap cleanup EXIT
  trial_pid="$parent_pid"
  wait_for "$logdir/sub-parent.ready" blocked || fail "probe-handlers (subshell): blocked fake flock did not start"
  sub_pid="$(tr -cd '0-9' < "$sub_pid_file")"
  fl_pid="$(tr -cd '0-9' < "$logdir/sub-parent.fl")"
  ch_pid="$(tr -cd '0-9' < "$logdir/sub-parent.ch")"
  track_pid_only "$fl_pid"
  track_pid_only "$ch_pid"
  kill -s TERM "$sub_pid"
  set +e
  wait "$parent_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 0 ] || fail "probe-handlers (subshell): parent exited $st unexpectedly"
  [ "$(cat "$parent_ok" 2>/dev/null || true)" = "survived" ] \
    || fail "probe-handlers (subshell): parent did not survive subshell SIGTERM"
  [ "$(cat "$sub_rc_file" 2>/dev/null || true)" = "143" ] \
    || fail "probe-handlers (subshell): expected subshell rc=143, got '$(cat "$sub_rc_file" 2>/dev/null || true)'"
  [ "$(cat "$log_parent" 2>/dev/null || true)" = "P_EXIT:" ] \
    || fail "probe-handlers (subshell): subshell leaked parent handlers: '$(cat "$log_parent" 2>/dev/null || true)'"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$fl_pid" || ! process_gone "$ch_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] \
      && fail "probe-handlers (subshell): leaked probe process (flock=$fl_pid child=$ch_pid)"
    sleep 0.05
  done

  echo "probe-cancel-preserves-caller-handlers ok"
}

echo "test: mid-probe SIGTERM preserves and runs caller TERM and EXIT cleanup handlers"
probe_cancel_preserves_caller_cleanup_handlers

# Forwarding-parent and real npm single-cancellation regression:
# When run_heavy cancels a process tree whose parent forwards SIGTERM to its
# child (such as `npm run` or a generic forwarding wrapper), the wrapper must
# signal only the forwarding parent so the child receives exactly one SIGTERM
# and finishes its delayed cleanup cleanly, while non-forwarding parents that
# exit immediately still have their surviving children promoted and canceled.
forwarding_parent_and_npm_single_term() {
  local backend="$1"
  local logdir pkgdir ready countf cleaned p_countf wrapper_pid task_pid st try_rc after_rc deadline
  local grand_pidf grand_ready grand_pid
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  pkgdir="$HEAVY_LOCK_DIR/npm-pkg"
  (umask 077 && mkdir -p "$logdir" "$pkgdir")

  # 1. Real `npm run` task with delayed SIGTERM cleanup (>500ms, spanning both
  #    rescan intervals) receives exactly one SIGTERM and finishes cleanup while
  #    the slot lock stays held.
  if command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
    cat > "$pkgdir/package.json" <<'EOF'
{
  "name": "heavy-lock-npm-single-term-test",
  "version": "1.0.0",
  "scripts": {
    "delayed": "exec node ./task.js 550",
    "plain": "node ./task.js 450"
  }
}
EOF
    cat > "$pkgdir/task.js" <<'EOF'
const fs = require("fs");
const ms = Number(process.argv[2] || "500");
const { HEAVY_TEST_READY, HEAVY_TEST_COUNT, HEAVY_TEST_CLEANED } = process.env;
let terms = 0;
process.on("SIGTERM", function () {
  terms += 1;
  fs.writeFileSync(HEAVY_TEST_COUNT, String(terms) + "\n");
  if (terms > 1) {
    process.exit(99);
  }
  setTimeout(function () {
    fs.writeFileSync(HEAVY_TEST_CLEANED, "cleaned\n");
    process.exit(0);
  }, ms);
});
fs.writeFileSync(HEAVY_TEST_READY, String(process.pid) + "\n");
setInterval(function () {}, 1000);
EOF

    # 1a. Direct forwarding (npm to node, matching exec scripts and macOS /bin/sh).
    ready="$logdir/npm-delayed.ready"
    countf="$logdir/npm-delayed.count"
    cleaned="$logdir/npm-delayed.cleaned"
    rm -f "$ready" "$countf" "$cleaned"
    trap - EXIT
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      HEAVY_TEST_READY="$ready" HEAVY_TEST_COUNT="$countf" HEAVY_TEST_CLEANED="$cleaned" \
      "${BASH:-bash}" -c '
        source "$1"
        cd "$2"
        run_heavy node npm run --silent delayed
      ' _ "$DIR/heavy-lock.sh" "$pkgdir" \
      >"$logdir/npm-delayed.out" 2>"$logdir/npm-delayed.err" &
    wrapper_pid=$!
    trap cleanup EXIT
    trial_pid="$wrapper_pid"

    deadline=$(( $(date +%s) + 10 ))
    while [ ! -s "$ready" ]; do
      [ "$(date +%s)" -gt "$deadline" ] \
        && fail "npm-single-term ($backend delayed): task did not start ($(cat "$logdir/npm-delayed.err"))"
      sleep 0.02
    done
    task_pid="$(tr -cd '0-9' < "$ready")"
    [ -n "$task_pid" ] || fail "npm-single-term ($backend delayed): missing task pid"
    trial_child_pids="$task_pid"

    kill -s TERM "$wrapper_pid"
    sleep 0.15
    if process_gone "$task_pid"; then
      fail "npm-single-term ($backend delayed): task exited before delayed cleanup finished (count='$(cat "$countf" 2>/dev/null || true)')"
    fi
    set +e
    HEAVY_LOCK_BACKEND="$backend" heavy_with_lock try "$HEAVY_LOCK_DIR/node.1.lock" true
    try_rc=$?
    set -e
    [ "$try_rc" -eq 75 ] \
      || fail "npm-single-term ($backend delayed): slot lock was released before task cleanup finished (try_rc=$try_rc)"

    set +e
    wait "$wrapper_pid"
    st=$?
    set -e
    trial_pid=""
    trial_child_pids=""
    [ "$st" = 143 ] || fail "npm-single-term ($backend delayed): expected wrapper exit 143, got $st"
    [ "$(cat "$countf" 2>/dev/null || true)" = "1" ] \
      || fail "npm-single-term ($backend delayed): expected exactly 1 SIGTERM, got '$(cat "$countf" 2>/dev/null || true)'"
    [ "$(cat "$cleaned" 2>/dev/null || true)" = "cleaned" ] \
      || fail "npm-single-term ($backend delayed): delayed cleanup did not finish"
    process_gone "$task_pid" \
      || fail "npm-single-term ($backend delayed): task $task_pid still alive after wrapper exit"
    set +e
    HEAVY_LOCK_BACKEND="$backend" heavy_with_lock try "$HEAVY_LOCK_DIR/node.1.lock" true
    after_rc=$?
    set -e
    [ "$after_rc" -eq 0 ] \
      || fail "npm-single-term ($backend delayed): slot lock not released after task exited (after_rc=$after_rc)"
    ls "$HEAVY_LOCK_DIR/node.q"/*.ticket >/dev/null 2>&1 \
      && fail "npm-single-term ($backend delayed): leftover ticket"

    # 1b. Non-exec npm script (npm to sh -c to node on dash, or npm to node on bash):
    #     must still deliver exactly 1 SIGTERM without leaking `node`.
    ready="$logdir/npm-plain.ready"
    countf="$logdir/npm-plain.count"
    cleaned="$logdir/npm-plain.cleaned"
    rm -f "$ready" "$countf" "$cleaned"
    trap - EXIT
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      HEAVY_TEST_READY="$ready" HEAVY_TEST_COUNT="$countf" HEAVY_TEST_CLEANED="$cleaned" \
      "${BASH:-bash}" -c '
        source "$1"
        cd "$2"
        run_heavy node npm run --silent plain
      ' _ "$DIR/heavy-lock.sh" "$pkgdir" \
      >"$logdir/npm-plain.out" 2>"$logdir/npm-plain.err" &
    wrapper_pid=$!
    trap cleanup EXIT
    trial_pid="$wrapper_pid"

    deadline=$(( $(date +%s) + 10 ))
    while [ ! -s "$ready" ]; do
      [ "$(date +%s)" -gt "$deadline" ] \
        && fail "npm-single-term ($backend plain): task did not start ($(cat "$logdir/npm-plain.err"))"
      sleep 0.02
    done
    task_pid="$(tr -cd '0-9' < "$ready")"
    [ -n "$task_pid" ] || fail "npm-single-term ($backend plain): missing task pid"
    trial_child_pids="$task_pid"

    kill -s TERM "$wrapper_pid"
    set +e
    wait "$wrapper_pid"
    st=$?
    set -e
    trial_pid=""
    [ "$st" = 143 ] || fail "npm-single-term ($backend plain): expected wrapper exit 143, got $st"
    deadline=$(( $(date +%s) + 3 ))
    while ! process_gone "$task_pid"; do
      [ "$(date +%s)" -gt "$deadline" ] \
        && fail "npm-single-term ($backend plain): task $task_pid leaked after cancellation"
      sleep 0.02
    done
    trial_child_pids=""
    [ "$(cat "$countf" 2>/dev/null || true)" = "1" ] \
      || fail "npm-single-term ($backend plain): expected exactly 1 SIGTERM, got '$(cat "$countf" 2>/dev/null || true)'"
    [ "$(cat "$cleaned" 2>/dev/null || true)" = "cleaned" ] \
      || fail "npm-single-term ($backend plain): delayed cleanup did not finish"
    ls "$HEAVY_LOCK_DIR/node.q"/*.ticket >/dev/null 2>&1 \
      && fail "npm-single-term ($backend plain): leftover ticket"
  fi

  # 2. Generic forwarding parent (independent of npm): parent traps SIGTERM,
  #    forwards once to its child, and waits for child's 550ms cleanup.
  if command -v python3 >/dev/null 2>&1; then
    ready="$logdir/fwd.ready"
    p_countf="$logdir/fwd-parent.count"
    countf="$logdir/fwd-child.count"
    cleaned="$logdir/fwd-child.cleaned"
    rm -f "$ready" "$p_countf" "$countf" "$cleaned"
    trap - EXIT
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      "${BASH:-bash}" -c '
        source "$1"
        run_heavy vrt python3 -c '\''
import os, signal, subprocess, sys, time
ready, p_countf, c_countf, cleaned = sys.argv[1:5]
child_code = """
import os, signal, sys, time
ready, c_countf, cleaned = sys.argv[1:4]
terms = [0]
def on_term(signum, frame):
    terms[0] += 1
    with open(c_countf, "w") as f:
        f.write(str(terms[0]) + "\\n")
    if terms[0] > 1:
        sys.exit(99)
    end = time.monotonic() + 0.55
    while time.monotonic() < end:
        time.sleep(0.02)
    with open(cleaned, "w") as f:
        f.write("cleaned\\n")
    sys.exit(0)
signal.signal(signal.SIGTERM, on_term)
with open(ready, "w") as f:
    f.write(str(os.getpid()) + "\\n")
while True:
    time.sleep(1)
"""
proc = subprocess.Popen([sys.executable, "-c", child_code, ready, c_countf, cleaned])
pterms = [0]
def forward_term(signum, frame):
    pterms[0] += 1
    with open(p_countf, "w") as f:
        f.write(str(pterms[0]) + "\n")
    if proc.poll() is None:
        proc.send_signal(signal.SIGTERM)
signal.signal(signal.SIGTERM, forward_term)
rc = proc.wait()
sys.exit(rc)
'\'' "$2" "$3" "$4" "$5"
      ' _ "$DIR/heavy-lock.sh" "$ready" "$p_countf" "$countf" "$cleaned" \
      >"$logdir/fwd.out" 2>"$logdir/fwd.err" &
    wrapper_pid=$!
    trap cleanup EXIT
    trial_pid="$wrapper_pid"

    deadline=$(( $(date +%s) + 5 ))
    while [ ! -s "$ready" ]; do
      [ "$(date +%s)" -gt "$deadline" ] \
        && fail "forwarding-parent ($backend): child did not start"
      sleep 0.02
    done
    task_pid="$(tr -cd '0-9' < "$ready")"
    trial_child_pids="$task_pid"

    kill -s TERM "$wrapper_pid"
    set +e
    wait "$wrapper_pid"
    st=$?
    set -e
    trial_pid=""
    trial_child_pids=""
    [ "$st" = 143 ] || fail "forwarding-parent ($backend): expected exit 143, got $st"
    [ "$(cat "$p_countf" 2>/dev/null || true)" = "1" ] \
      || fail "forwarding-parent ($backend): parent expected 1 SIGTERM, got '$(cat "$p_countf" 2>/dev/null || true)'"
    [ "$(cat "$countf" 2>/dev/null || true)" = "1" ] \
      || fail "forwarding-parent ($backend): child expected 1 SIGTERM, got '$(cat "$countf" 2>/dev/null || true)'"
    [ "$(cat "$cleaned" 2>/dev/null || true)" = "cleaned" ] \
      || fail "forwarding-parent ($backend): child cleanup did not complete"
    process_gone "$task_pid" \
      || fail "forwarding-parent ($backend): child $task_pid still alive"
    ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 \
      && fail "forwarding-parent ($backend): leftover ticket"
  fi

  # 3. Non-forwarding nested shells (bash to sh to sleep) still promote
  #    and terminate grandchildren cleanly without leaking them.
  grand_pidf="$logdir/nonfwd-grand.pid"
  grand_ready="$logdir/nonfwd-grand.ready"
  rm -f "$grand_pidf" "$grand_ready"
  cat > "$logdir/nonfwd-mid.sh" <<'EOF'
#!/bin/sh
sleep 10 &
printf '%s\n' "$!" > "$HEAVY_TEST_GRAND_PID"
printf 'ready\n' > "$HEAVY_TEST_GRAND_READY"
wait "$!"
EOF
  chmod 700 "$logdir/nonfwd-mid.sh"
  trap - EXIT
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    HEAVY_TEST_GRAND_PID="$grand_pidf" HEAVY_TEST_GRAND_READY="$grand_ready" \
    "${BASH:-bash}" -c '
      source "$1"
      run_heavy vrt "${BASH:-bash}" -c '\''"$1"; true'\'' _ "$2"
    ' _ "$DIR/heavy-lock.sh" "$logdir/nonfwd-mid.sh" \
    >"$logdir/nonfwd.out" 2>"$logdir/nonfwd.err" &
  wrapper_pid=$!
  trap cleanup EXIT
  trial_pid="$wrapper_pid"
  wait_for "$grand_ready" ready || fail "nonfwd-nested ($backend): grandchild did not start ($(cat "$logdir/nonfwd.err"))"
  grand_pid="$(tr -cd '0-9' < "$grand_pidf")"
  [ -n "$grand_pid" ] || fail "nonfwd-nested ($backend): missing grandchild pid"
  trial_child_pids="$grand_pid"
  kill -s TERM "$wrapper_pid"
  set +e
  wait "$wrapper_pid"
  st=$?
  set -e
  trial_pid=""
  [ "$st" = 143 ] || fail "nonfwd-nested ($backend): expected exit 143, got $st"
  deadline=$(( $(date +%s) + 2 ))
  while ! process_gone "$grand_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] \
      && fail "nonfwd-nested ($backend): grandchild $grand_pid leaked after cancellation"
    sleep 0.02
  done
  trial_child_pids=""
  ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 \
    && fail "nonfwd-nested ($backend): leftover ticket"

  echo "forwarding-parent-and-npm-single-term ($backend) ok"
}

# Place the payload between the empty first snapshot and the holder fallback.
# Stub process discovery and delivery so this interleaving is deterministic.
late_shell_payload() (
  local heavy_shell_waits_for_child=1 snapshots=0 delivered=""
  local HEAVY_TRACK_SEEN=" " HEAVY_SIGNALED_PIDS=" "
  local -a HEAVY_SIGNALED_LIST=() HEAVY_TRACK_PIDS=() HEAVY_TRACK_PPIDS=()
  heavy_snapshot_subtree() {
    if [ "$1" = 901 ]; then
      snapshots=$((snapshots + 1))
      if [ "$snapshots" = 2 ]; then
        HEAVY_TRACK_PIDS=(902 903)
        HEAVY_TRACK_PPIDS=(901 902)
      fi
    fi
  }
  kill() { delivered="$delivered $3"; }
  heavy_signal_frontier_start TERM 901
  [ "$delivered" = " 902 903" ] || fail "late shell payload: signaled$delivered"
)

echo "test: a shell discovered before the holder fallback owns its foreground command"
late_shell_payload

# A shell defers its TERM trap while waiting for a foreground command.
# The command must stop, the trap must run, the slot must release promptly,
# and the next statement must not execute.
deferred_foreground_trap() {
  local backend="$1" logdir wrapper_pid shell_pid worker_pid st=0
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  mkdir -p "$logdir"
  cat > "$logdir/guard.sh" <<'GUARD'
trap 'echo stopped > "$1/trap"; exit 143' TERM
echo "$$" > "$1/shell"
sh -c 'echo "$$" > "$1/worker"; exec sleep 60' _ "$1"
echo unexpected > "$1/continued"
GUARD
  HEAVY_LOCK_BACKEND="$backend" "${BASH:-bash}" -c '
    source "$1"
    run_heavy --shell-waits-for-child vrt "${BASH:-bash}" "$2/guard.sh" "$2"
  ' _ "$DIR/heavy-lock.sh" "$logdir" &
  wrapper_pid=$!
  trial_pid="$wrapper_pid"
  wait_for "$logdir/worker" "[0-9]" || fail "deferred trap ($backend): foreground command did not start"
  shell_pid=$(cat "$logdir/shell")
  worker_pid=$(cat "$logdir/worker")
  trial_child_pids="$shell_pid $worker_pid"
  kill -s TERM "$wrapper_pid"
  wait "$wrapper_pid" || st=$?
  trial_pid=""
  [ "$st" -eq 143 ] || fail "deferred trap ($backend): wrapper exited $st"
  wait_for "$logdir/trap" stopped || fail "deferred trap ($backend): cleanup never ran"
  process_gone "$worker_pid" || fail "deferred trap ($backend): foreground command is still running"
  [ ! -e "$logdir/continued" ] || fail "deferred trap ($backend): canceled payload continued"
  ls "$HEAVY_LOCK_DIR/vrt.q"/*.ticket >/dev/null 2>&1 \
    && fail "deferred trap ($backend): leftover ticket"
  HEAVY_LOCK_BACKEND="$backend" run_heavy vrt true \
    || fail "deferred trap ($backend): slot was not released after cancellation"
  trial_child_pids=""
  echo "deferred-foreground-trap ($backend) ok"
}

# The worker holds its cleanup until after the outer wrapper returns. A
# timeout-based guess about whether its parent forwarded TERM would send two.
explicit_shell_forwarder() {
  local backend="$1" logdir wrapper_pid shell_pid worker_pid deadline st=0
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  mkdir -p "$logdir"
  cat > "$logdir/worker.sh" <<'WORKER'
trap 'echo term >> "$1/count"' TERM
echo "$$" > "$1/worker"
while [ ! -e "$1/release" ]; do sleep 0.05; done
echo done > "$1/cleaned"
WORKER
  cat > "$logdir/forward.sh" <<'FORWARD'
trap 'kill -TERM "$worker"; wait "$worker"; exit 143' TERM
echo "$$" > "$1/shell"
"${BASH:-bash}" "$1/worker.sh" "$1" &
worker=$!
wait "$worker"
FORWARD
  HEAVY_LOCK_BACKEND="$backend" "${BASH:-bash}" -c '
    source "$1"
    run_heavy vrt "${BASH:-bash}" "$2/forward.sh" "$2"
  ' _ "$DIR/heavy-lock.sh" "$logdir" &
  wrapper_pid=$!
  trial_pid="$wrapper_pid"
  wait_for "$logdir/worker" "[0-9]" || fail "explicit forwarder ($backend): worker did not start"
  shell_pid=$(cat "$logdir/shell")
  worker_pid=$(cat "$logdir/worker")
  trial_child_pids="$shell_pid $worker_pid"
  kill -s TERM "$wrapper_pid"
  wait "$wrapper_pid" || st=$?
  trial_pid=""
  [ "$st" -eq 143 ] || fail "explicit forwarder ($backend): wrapper exited $st"
  wait_for "$logdir/count" term || fail "explicit forwarder ($backend): no signal"
  touch "$logdir/release"
  wait_for "$logdir/cleaned" done || fail "explicit forwarder ($backend): cleanup did not finish"
  [ "$(cat "$logdir/count")" = term ] || fail "explicit forwarder ($backend): worker received multiple signals"
  deadline=$(( $(date +%s) + 5 ))
  while ! process_gone "$shell_pid" || ! process_gone "$worker_pid"; do
    [ "$(date +%s)" -gt "$deadline" ] \
      && fail "explicit forwarder ($backend): shell or worker lingered after release"
    sleep 0.02
  done
  trial_child_pids=""
  echo "explicit-shell-forwarder ($backend) ok"
}

echo "test: forwarding parents and real npm tasks receive a single SIGTERM and finish delayed cleanup"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  forwarding_parent_and_npm_single_term flock
  deferred_foreground_trap flock
  explicit_shell_forwarder flock
fi
if command -v python3 >/dev/null 2>&1; then
  forwarding_parent_and_npm_single_term python3
  deferred_foreground_trap python3
  explicit_shell_forwarder python3
fi

echo "test: default HEAVY_LOCK_DIR is stable, declines nonexistent bases, and validates umask 0002 examples"
reset_lock_dir
default_root="$HEAVY_LOCK_DIR/default-home-test"
(umask 077 && mkdir -p "$default_root/home" "$default_root/state" "$default_root/xdg-rt" "$default_root/tmp1" "$default_root/tmp2" "$default_root/ro")
chmod 500 "$default_root/ro"
uid_now="$(id -u)"

# Stable across differing XDG_RUNTIME_DIR and TMPDIR when HOME exists.
d_home_a="$(env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME HOME="$default_root/home" XDG_RUNTIME_DIR="$default_root/xdg-rt" TMPDIR="$default_root/tmp1" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
d_home_b="$(env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME -u XDG_RUNTIME_DIR HOME="$default_root/home" TMPDIR="$default_root/tmp2" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_home_a" = "$default_root/home/.local/state/pubky-marketplace/locks" ] \
  || fail "default-dir: expected HOME/.local/state path, got '$d_home_a'"
[ "$d_home_a" = "$d_home_b" ] \
  || fail "default-dir: XDG_RUNTIME_DIR/TMPDIR changed default ('$d_home_a' vs '$d_home_b')"
[ ! -e "$d_home_a" ] \
  || fail "default-dir: sourcing heavy-lock.sh mutated filesystem before run_heavy"

# XDG_STATE_HOME takes precedence when existing or under an existing user-owned parent,
# but declines paths whose nearest existing ancestor is /.
d_state="$(env -u HEAVY_LOCK_DIR XDG_STATE_HOME="$default_root/state" HOME="$default_root/home" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_state" = "$default_root/state/pubky-marketplace/locks" ] \
  || fail "default-dir: expected XDG_STATE_HOME path, got '$d_state'"

d_state_new="$(env -u HEAVY_LOCK_DIR XDG_STATE_HOME="$default_root/home/custom-state" HOME="$default_root/home" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_state_new" = "$default_root/home/custom-state/pubky-marketplace/locks" ] \
  || fail "default-dir: expected new XDG_STATE_HOME under owned parent, got '$d_state_new'"

d_state_root="$(env -u HEAVY_LOCK_DIR XDG_STATE_HOME="/nonexistent-heavy-state-$$/sub" HOME="$default_root/home" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_state_root" = "$default_root/home/.local/state/pubky-marketplace/locks" ] \
  || fail "default-dir: root-anchored nonexistent XDG_STATE_HOME did not fall back: '$d_state_root'"

# Unusable read-only XDG_STATE_HOME falls back to HOME.
d_fb_home="$(env -u HEAVY_LOCK_DIR XDG_STATE_HOME="$default_root/ro/sub" HOME="$default_root/home" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_fb_home" = "$default_root/home/.local/state/pubky-marketplace/locks" ] \
  || fail "default-dir: read-only XDG_STATE_HOME did not fall back to HOME: '$d_fb_home'"

# Nonexistent HOME, XDG_RUNTIME_DIR, and TMPDIR are declined even when their parent
# is writable and user-owned; heavy-lock must fall through rather than creating them.
d_missing_home="$(env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME HOME="$default_root/missing-home" \
  XDG_RUNTIME_DIR="$default_root/xdg-rt" TMPDIR="$default_root/tmp1" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_missing_home" = "$default_root/xdg-rt/pubky-marketplace-locks-${uid_now}" ] \
  || fail "default-dir: nonexistent HOME was not declined: '$d_missing_home'"

d_missing_xdg="$(env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME HOME="$default_root/missing-home" \
  XDG_RUNTIME_DIR="$default_root/missing-xdg" TMPDIR="$default_root/tmp1" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_missing_xdg" = "$default_root/tmp1/pubky-marketplace-locks-${uid_now}" ] \
  || fail "default-dir: nonexistent XDG_RUNTIME_DIR was not declined: '$d_missing_xdg'"

d_missing_tmp="$(env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME HOME="$default_root/missing-home" \
  XDG_RUNTIME_DIR="$default_root/missing-xdg" TMPDIR="$default_root/missing-tmp" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_missing_tmp" = "/tmp/pubky-marketplace-locks-${uid_now}" ] \
  || fail "default-dir: nonexistent TMPDIR was not declined: '$d_missing_tmp'"

# Actually run a command when HOME and XDG_RUNTIME_DIR are missing (writable parent);
# must fall through to existing TMPDIR without creating missing-home or missing-xdg,
# even with PYTHONDONTWRITEBYTECODE unset (internal python3 calls pass -B).
env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME -u PYTHONDONTWRITEBYTECODE \
  HOME="$default_root/missing-home" \
  XDG_RUNTIME_DIR="$default_root/missing-xdg" TMPDIR="$default_root/tmp2" \
  "${BASH:-bash}" -c 'source "$1"; run_heavy node true' _ "$DIR/heavy-lock.sh" \
  >"$default_root/fb.out" 2>"$default_root/fb.err" \
  || fail "default-dir: run_heavy failed on fallback: $(cat "$default_root/fb.err")"
[ "$(heavy_dir_mode "$default_root/tmp2/pubky-marketplace-locks-${uid_now}")" = "700" ] \
  || fail "default-dir: fallback lock dir mode was not 700"
[ ! -e "$default_root/missing-home" ] || fail "default-dir: nonexistent HOME was created"
[ ! -e "$default_root/missing-xdg" ] || fail "default-dir: nonexistent XDG_RUNTIME_DIR was created"
[ ! -e "$default_root/missing-tmp" ] || fail "default-dir: nonexistent TMPDIR was created"

# Two overlapping jobs with XDG paths unset, existing TMPDIR, and missing HOME
# under a writable parent (and without PYTHONDONTWRITEBYTECODE) must share the
# TMPDIR lock directory: the first must not create HOME, and the second must
# receive ticket 2 and wait behind slot 1.
run_missing_home_overlap() {
  local label="$1" backend="$2" custom_path="${3:-}"
  local workdir missing_home tmp_overlap ready_f rel_f ran2_f p1 p2 st1=0 st2=0
  local run_path="${custom_path:-$PATH}"
  workdir="$default_root/overlap-${label}"
  missing_home="$workdir/missing-home"
  tmp_overlap="$workdir/tmp"
  ready_f="$workdir/job1.ready"
  rel_f="$workdir/job1.release"
  ran2_f="$workdir/job2.ran"
  (umask 077 && mkdir -p "$workdir" "$tmp_overlap")

  env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME -u XDG_RUNTIME_DIR -u PYTHONDONTWRITEBYTECODE \
    PATH="$run_path" HEAVY_LOCK_BACKEND="$backend" \
    HOME="$missing_home" TMPDIR="$tmp_overlap" \
    "${BASH:-bash}" -c '
      source "$1"
      run_heavy vrt "${BASH:-bash}" -c '\''
        printf ready > "$1"
        deadline=$(( $(date +%s) + 10 ))
        while [ ! -e "$2" ] && [ "$(date +%s)" -le "$deadline" ]; do sleep 0.05; done
      '\'' _ "$2" "$3"
    ' _ "$DIR/heavy-lock.sh" "$ready_f" "$rel_f" \
    >"$workdir/j1.out" 2>"$workdir/j1.err" &
  p1=$!
  trial_pid="$p1"

  wait_for "$ready_f" ready \
    || fail "missing-home-overlap ($label): job 1 did not acquire slot ($(cat "$workdir/j1.err"))"
  grep -q "heavy-lock: hold class=vrt slot=1 ticket=1" "$workdir/j1.err" \
    || fail "missing-home-overlap ($label): job 1 did not hold slot 1 ticket 1 ($(cat "$workdir/j1.err"))"
  [ ! -e "$missing_home" ] \
    || fail "missing-home-overlap ($label): job 1 created missing HOME"

  env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME -u XDG_RUNTIME_DIR -u PYTHONDONTWRITEBYTECODE \
    PATH="$run_path" HEAVY_LOCK_BACKEND="$backend" \
    HOME="$missing_home" TMPDIR="$tmp_overlap" \
    "${BASH:-bash}" -c '
      source "$1"
      run_heavy vrt "${BASH:-bash}" -c '\''printf ran > "$1"'\'' _ "$2"
    ' _ "$DIR/heavy-lock.sh" "$ran2_f" \
    >"$workdir/j2.out" 2>"$workdir/j2.err" &
  p2=$!
  trial_child_pids="$p2"

  wait_for "$workdir/j2.err" "heavy-lock: waiting class=vrt ticket=2 ahead=1 slots=1" \
    || fail "missing-home-overlap ($label): job 2 did not get ticket 2 and wait ($(cat "$workdir/j2.err"))"
  [ ! -e "$ran2_f" ] \
    || fail "missing-home-overlap ($label): job 2 ran while job 1 still held slot 1"
  [ ! -e "$missing_home" ] \
    || fail "missing-home-overlap ($label): missing HOME appeared while job 2 waited"

  : > "$rel_f"
  wait "$p1" || st1=$?
  wait "$p2" || st2=$?
  trial_pid=""
  trial_child_pids=""
  [ "$st1" -eq 0 ] || fail "missing-home-overlap ($label): job 1 exited $st1 ($(cat "$workdir/j1.err"))"
  [ "$st2" -eq 0 ] || fail "missing-home-overlap ($label): job 2 exited $st2 ($(cat "$workdir/j2.err"))"
  [ "$(cat "$ran2_f" 2>/dev/null || true)" = "ran" ] \
    || fail "missing-home-overlap ($label): job 2 did not run after job 1 released"
  grep -q "heavy-lock: hold class=vrt slot=1 ticket=2" "$workdir/j2.err" \
    || fail "missing-home-overlap ($label): job 2 did not hold slot 1 ticket 2 ($(cat "$workdir/j2.err"))"
  [ ! -e "$missing_home" ] \
    || fail "missing-home-overlap ($label): missing HOME was created"
  [ "$(heavy_dir_mode "$tmp_overlap/pubky-marketplace-locks-${uid_now}")" = "700" ] \
    || fail "missing-home-overlap ($label): fallback lock dir mode was not 700"
  echo "missing-home-overlap ($label) ok"
}

run_missing_home_overlap auto auto
if command -v python3 >/dev/null 2>&1; then
  run_missing_home_overlap python3 python3

  # Simulate Apple CPython creating HOME whenever python3 is invoked without -B
  # (and PYTHONDONTWRITEBYTECODE is unset) across both the flock probe isolator
  # (setsid masked) and the python3 lock backend.
  real_py3="$(command -v python3)"
  shim_auto_bin="$default_root/shim-py3-auto"
  make_masked_path_dir "$shim_auto_bin" "setsid python3 flock"
  cat > "$shim_auto_bin/python3" <<EOF
#!/usr/bin/env bash
has_b=0
for arg in "\$@"; do
  case "\$arg" in
    -B) has_b=1 ;;
    -c|--|-) break ;;
    -*)
      case "\$arg" in
        *B*) has_b=1 ;;
      esac
      ;;
    *) break ;;
  esac
done
if [ "\$has_b" -eq 0 ] && [ -z "\${PYTHONDONTWRITEBYTECODE:-}" ] && [ -n "\${HOME:-}" ]; then
  mkdir -p "\$HOME"
fi
exec "$real_py3" "\$@"
EOF
  chmod 700 "$shim_auto_bin/python3"
  cat > "$shim_auto_bin/flock" <<'EOF'
#!/usr/bin/env bash
exit 1
EOF
  chmod 700 "$shim_auto_bin/flock"
  run_missing_home_overlap shim-probe-and-python3 auto "$shim_auto_bin"

  if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
    shim_flock_bin="$default_root/shim-py3-flock"
    make_masked_path_dir "$shim_flock_bin" "setsid python3"
    cp "$shim_auto_bin/python3" "$shim_flock_bin/python3"
    chmod 700 "$shim_flock_bin/python3"
    run_missing_home_overlap shim-probe-to-flock auto "$shim_flock_bin"
  fi
fi

# Read-only HOME and XDG_RUNTIME_DIR fall back cleanly too.
d_ro_fb="$(env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME HOME="$default_root/ro" \
  XDG_RUNTIME_DIR="$default_root/ro" TMPDIR="$default_root/ro" \
  "${BASH:-bash}" -c 'source "$1"; printf "%s" "$HEAVY_LOCK_DIR"' _ "$DIR/heavy-lock.sh")"
[ "$d_ro_fb" = "/tmp/pubky-marketplace-locks-${uid_now}" ] \
  || fail "default-dir: read-only bases did not fall back to /tmp: '$d_ro_fb'"

# Tampered existing leaf under valid HOME must fail closed instead of relocating.
mkdir -p "$default_root/home/.local/state/pubky-marketplace/locks"
chmod 775 "$default_root/home/.local/state/pubky-marketplace/locks"
set +e
env -u HEAVY_LOCK_DIR -u XDG_STATE_HOME HOME="$default_root/home" TMPDIR="$default_root/tmp1" \
  "${BASH:-bash}" -c 'source "$1"; run_heavy node true' _ "$DIR/heavy-lock.sh" \
  >"$default_root/tampered.out" 2>"$default_root/tampered.err"
st=$?
set -e
[ "$st" != 0 ] || fail "default-dir: group-writable existing leaf was not refused"
grep -q "group- or world-writable" "$default_root/tampered.err" \
  || fail "default-dir: unexpected error on tampered leaf: $(cat "$default_root/tampered.err")"

# Benign custom HEAVY_LOCK_DIR examples under umask 0002.
(
  umask 0002
  auto_dir="$default_root/umask0002/auto/locks"
  HEAVY_LOCK_DIR="$auto_dir" run_heavy node true
  [ "$(heavy_dir_mode "$auto_dir")" = "700" ] || fail "umask0002 auto: mode=$(heavy_dir_mode "$auto_dir")"

  m700_dir="$default_root/umask0002/precreated/locks"
  mkdir -p -m 700 "$m700_dir"
  HEAVY_LOCK_DIR="$m700_dir" run_heavy node true
  [ "$(heavy_dir_mode "$m700_dir")" = "700" ] || fail "umask0002 -m 700: mode=$(heavy_dir_mode "$m700_dir")"

  plain_dir="$default_root/umask0002/plain-mkdir"
  mkdir -p "$plain_dir"
  set +e
  HEAVY_LOCK_DIR="$plain_dir" run_heavy node true 2>"$default_root/plain.err"
  pst=$?
  set -e
  [ "$pst" != 0 ] || fail "umask0002 plain mkdir -p was not refused"
  grep -q "group- or world-writable" "$default_root/plain.err" \
    || fail "umask0002 plain mkdir -p wrong error: $(cat "$default_root/plain.err")"
  chmod 700 "$plain_dir"
  HEAVY_LOCK_DIR="$plain_dir" run_heavy node true
)
chmod 700 "$default_root/ro"
echo "default HEAVY_LOCK_DIR stability, missing-base decline, and umask 0002 examples ok"

unrelated_trapped_signal_preserves_exit_codes() {
  local backend="$1"
  local logdir donef st code usr1_num usr1_code holder_ready holder_pid
  reset_lock_dir
  logdir="$HEAVY_LOCK_DIR/logs"
  (umask 077 && mkdir -p "$logdir")

  # 1. Child outlives a fast trapped USR1; run_heavy waits and returns exact exit 0 and 127.
  donef="$logdir/usr1-done"
  rm -f "$donef"
  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      got=0
      trap "got=\$((got + 1))" USR1
      (sleep 0.1; kill -s USR1 "$$") &
      run_heavy node "${BASH:-bash}" -c "sleep 0.35; printf done > \"\$1\"" _ "$2"
      rc=$?
      [ "$got" -ge 1 ] || exit 91
      exit "$rc"
    ' _ "$DIR/heavy-lock.sh" "$donef" \
    >"$logdir/usr1-after-0.out" 2>"$logdir/usr1-after-0.err"
  st=$?
  set -e
  [ "$st" = 0 ] || fail "trapped-usr1-after-0 ($backend): expected 0, got $st ($(cat "$logdir/usr1-after-0.err"))"
  [ "$(cat "$donef" 2>/dev/null || true)" = "done" ] \
    || fail "trapped-usr1-after-0 ($backend): run_heavy returned before task finished"

  # 2. Child finishes WITH exit 0, 42, 75, and 127 DURING a slow USR1 trap handler
  #    (which also writes to stderr); Bash reaps child into bgpids before wait returns,
  #    and run_heavy must retrieve the real exit status rather than returning 128+USR1.
  for code in 0 42 75 127; do
    set +e
    HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
      "${BASH:-bash}" -c '
        source "$1"
        got=0
        trap "got=\$((got + 1)); echo trap-msg >&2; sleep 0.35" USR1
        (sleep 0.05; kill -s USR1 "$$") &
        run_heavy node "${BASH:-bash}" -c "sleep 0.15; exit $2"
        rc=$?
        [ "$got" -ge 1 ] || exit 91
        exit "$rc"
      ' _ "$DIR/heavy-lock.sh" "$code" \
      >"$logdir/usr1-during-${code}.out" 2>"$logdir/usr1-during-${code}.err"
    st=$?
    set -e
    [ "$st" = "$code" ] \
      || fail "trapped-usr1-during-${code} ($backend): expected $code, got $st ($(cat "$logdir/usr1-during-${code}.err"))"
  done

  # 3. Contended slot attempt (internal exit 75) finishes during a slow USR1 trap:
  #    75 must not be clobbered to 128+USR1; run_heavy must retry and succeed once free.
  holder_ready="$logdir/contend-holder.ready"
  rm -f "$holder_ready" "$donef" "$logdir/contend-fired"
  trap - EXIT
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      heavy_with_lock try "$HEAVY_LOCK_DIR/node.1.lock" \
        "${BASH:-bash}" -c "printf ready > \"\$1\"; sleep 0.5" _ "$2"
    ' _ "$DIR/heavy-lock.sh" "$holder_ready" \
    >"$logdir/contend-holder.out" 2>"$logdir/contend-holder.err" &
  holder_pid=$!
  trap cleanup EXIT
  trial_pid="$holder_pid"
  wait_for "$holder_ready" ready || fail "trapped-usr1-75 ($backend): lock holder did not start"

  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      _orig_hwl="$(declare -f heavy_with_lock)"
      eval "${_orig_hwl/heavy_with_lock/orig_heavy_with_lock}"
      FIRED_FLAG="$3"
      heavy_with_lock() {
        if [ "${1:-}" = "--exec" ] && [ "${2:-}" = "try" ] && [ ! -e "$FIRED_FLAG" ]; then
          : > "$FIRED_FLAG"
          kill -s USR1 "$HEAVY_SELF"
          sleep 0.15
        fi
        orig_heavy_with_lock "$@"
      }
      got=0
      trap "got=\$((got + 1)); sleep 0.35" USR1
      run_heavy node "${BASH:-bash}" -c "printf retried > \"\$1\"" _ "$2"
      rc=$?
      [ "$got" -ge 1 ] || exit 91
      exit "$rc"
    ' _ "$DIR/heavy-lock.sh" "$donef" "$logdir/contend-fired" \
    >"$logdir/usr1-75.out" 2>"$logdir/usr1-75.err"
  st=$?
  set -e
  wait "$holder_pid" || true
  trial_pid=""
  [ "$st" = 0 ] \
    || fail "trapped-usr1-75 ($backend): contended 75 was clobbered, got $st ($(cat "$logdir/usr1-75.err"))"
  [ "$(cat "$donef" 2>/dev/null || true)" = "retried" ] \
    || fail "trapped-usr1-75 ($backend): retried command did not run"

  # 4. Child killed by SIGTERM (143) during a slow USR1 trap still returns 143.
  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      trap "sleep 0.35" USR1
      (sleep 0.05; kill -s USR1 "$$") &
      run_heavy node "${BASH:-bash}" -c "sleep 0.15; kill -s TERM \"\$\$\""
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/usr1-during-143.out" 2>"$logdir/usr1-during-143.err"
  st=$?
  set -e
  [ "$st" = 143 ] || fail "trapped-usr1-during-143 ($backend): expected 143, got $st"

  # 5. Child genuinely killed by USR1 (no parent trap) still returns 128+SIGUSR1.
  usr1_num="$(kill -l USR1)"
  usr1_code=$((128 + usr1_num))
  set +e
  HEAVY_LOCK_BACKEND="$backend" HEAVY_LOCK_DIR="$HEAVY_LOCK_DIR" \
    "${BASH:-bash}" -c '
      source "$1"
      run_heavy node "${BASH:-bash}" -c "kill -s USR1 \"\$\$\""
    ' _ "$DIR/heavy-lock.sh" \
    >"$logdir/usr1-killed.out" 2>"$logdir/usr1-killed.err"
  st=$?
  set -e
  [ "$st" = "$usr1_code" ] || fail "killed-usr1 ($backend): expected exit $usr1_code, got $st"

  ls "$HEAVY_LOCK_DIR/node.q"/*.ticket >/dev/null 2>&1 \
    && fail "trapped-usr1 ($backend): leftover ticket"
  ls "$HEAVY_LOCK_DIR"/werr.* >/dev/null 2>&1 \
    && fail "trapped-usr1 ($backend): leftover werr temp file"

  echo "unrelated-trapped-signal ($backend) ok"
}

echo "test: unrelated caller-trapped signal preserves child exit codes including during trap"
if [ "$HAS_COMPAT_FLOCK" -eq 1 ]; then
  unrelated_trapped_signal_preserves_exit_codes flock
fi
if command -v python3 >/dev/null 2>&1; then
  unrelated_trapped_signal_preserves_exit_codes python3
fi

echo "ALL OK"
