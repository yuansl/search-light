#!/usr/bin/env bash

set -euo pipefail

uuid='search-light@icedman.github.com'
test_root="$(mktemp -d /tmp/search-light-devkit.XXXXXX)"
extension_dir="$test_root/data/gnome-shell/extensions/$uuid"
result_path="$test_root/result"
shell_log="$test_root/gnome-shell.log"
shell_pid=''

cleanup() {
  if [[ -n "$shell_pid" ]] && kill -0 "$shell_pid" 2>/dev/null; then
    kill "$shell_pid"
    wait "$shell_pid" 2>/dev/null || true
  fi
  rm -rf "$test_root"
}
trap cleanup EXIT

mkdir -p "$extension_dir" "$test_root/runtime"
chmod 700 "$test_root/runtime"
cp ./*.js metadata.json stylesheet.css "$extension_dir/"
cp -R schemas preferences effects apps ui "$extension_dir/"
mv "$extension_dir/extension.js" "$extension_dir/search-light.js"
cp tests/devkit-extension.js "$extension_dir/extension.js"

export XDG_DATA_HOME="$test_root/data"
export XDG_CONFIG_HOME="$test_root/config"
export XDG_CACHE_HOME="$test_root/cache"
export XDG_STATE_HOME="$test_root/state"
export XDG_RUNTIME_DIR="$test_root/runtime"
export SEARCH_LIGHT_DEVKIT_RESULT="$result_path"
export MUTTER_DEBUG_DUMMY_MODE_SPECS='1280x800'
export MUTTER_DEBUG_DUMMY_MONITOR_SCALES='1'
export NO_AT_BRIDGE='1'

gnome-shell \
  --devkit \
  --wayland \
  --headless \
  --virtual-monitor=1280x800 \
  --debug-control >"$shell_log" 2>&1 &
shell_pid=$!

shell_ready=false
for _ in {1..100}; do
  if ! kill -0 "$shell_pid" 2>/dev/null; then
    break
  fi
  if gdbus call \
    --session \
    --dest org.gnome.Shell \
    --object-path /org/gnome/Shell \
    --method org.freedesktop.DBus.Properties.Get \
    org.gnome.Shell \
    ShellVersion >/dev/null 2>&1; then
    shell_ready=true
    break
  fi
  sleep 0.1
done

if [[ "$shell_ready" != true ]]; then
  echo 'GNOME Shell devkit session did not become ready' >&2
  cat "$shell_log" >&2
  exit 1
fi

if ! gnome-extensions list | rg -x "$uuid"; then
  echo 'Search Light was not discovered in the devkit session' >&2
  cat "$shell_log" >&2
  exit 1
fi

gnome-extensions enable "$uuid"

for _ in {1..100}; do
  if [[ -f "$result_path" ]]; then
    break
  fi
  if ! kill -0 "$shell_pid" 2>/dev/null; then
    echo 'GNOME Shell devkit session crashed' >&2
    cat "$shell_log" >&2
    exit 1
  fi
  sleep 0.1
done

if [[ ! -f "$result_path" ]]; then
  echo 'Search Light devkit test timed out' >&2
  cat "$shell_log" >&2
  exit 1
fi

result="$(<"$result_path")"
if [[ "$result" != pass ]]; then
  echo "$result" >&2
  cat "$shell_log" >&2
  exit 1
fi

gnome-extensions disable "$uuid"
sleep 0.2
if ! kill -0 "$shell_pid" 2>/dev/null; then
  echo 'GNOME Shell devkit session crashed while disabling extension' >&2
  cat "$shell_log" >&2
  exit 1
fi

rm -f "$result_path"
gnome-extensions enable "$uuid"
for _ in {1..100}; do
  if [[ -f "$result_path" ]]; then
    break
  fi
  if ! kill -0 "$shell_pid" 2>/dev/null; then
    echo 'GNOME Shell devkit session crashed after re-enabling extension' >&2
    cat "$shell_log" >&2
    exit 1
  fi
  sleep 0.1
done

if [[ ! -f "$result_path" || "$(<"$result_path")" != pass ]]; then
  echo 'Search Light failed after disable/re-enable cycle' >&2
  cat "$shell_log" >&2
  exit 1
fi

gnome-extensions disable "$uuid"
if ! gdbus call \
  --session \
  --dest org.gnome.Shell \
  --object-path /org/gnome/Shell \
  --method org.freedesktop.DBus.Properties.Get \
  org.gnome.Shell \
  ShellVersion >/dev/null; then
  echo 'GNOME Shell stopped responding after final extension disable' >&2
  cat "$shell_log" >&2
  exit 1
fi

if rg -q 'Clutter:ERROR' "$shell_log"; then
  echo 'GNOME Shell reported a fatal Clutter error' >&2
  cat "$shell_log" >&2
  exit 1
fi

echo 'GNOME Shell devkit search test passed'
