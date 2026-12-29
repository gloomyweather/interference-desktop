#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ ${1:-} != --session ]]; then
  case "${1:-}" in
    --capture)
      mkdir -- "${2:?Choose a new directory for the comparison}"
      export CAPTURE_DIR="$(realpath "$2")"
      ;;
    ''|--timings|--cancel|--accessibility) unset CAPTURE_DIR ;;
    *) echo "Usage: bash native/tests/linux.sh [--timings | --cancel | --accessibility | --capture NEW_DIRECTORY]" >&2; exit 2 ;;
  esac
  root=$(mktemp -d)
  trap 'rm -rf "$root"' EXIT
  dpkg-deb -x release/native/interference_0.2.0_amd64.deb "$root/deb"
  cp release/native/Interference-0.2.0-x86_64.AppImage "$root/app.AppImage"
  chmod +x "$root/app.AppImage"
  for exe in "$root/deb/usr/bin/interference" "$root/app.AppImage"; do
    export HOME="$(mktemp -d "$root/home.XXXXXX")"
    export XDG_CONFIG_HOME=$HOME/config XDG_DATA_HOME=$HOME/data XDG_CACHE_HOME=$HOME/cache
    export XDG_SESSION_TYPE=x11 GDK_BACKEND=x11 GTK_USE_PORTAL=0 LIBGL_ALWAYS_SOFTWARE=1
    export APPIMAGE_EXTRACT_AND_RUN=1 LC_ALL=C.UTF-8
    unset WAYLAND_DISPLAY INTERFERENCE_PROFILE_DIR
    echo "Testing $(basename "$exe")"
    xvfb-run -a -s '-screen 0 1600x1000x24' dbus-run-session -- bash native/tests/linux.sh --session "$exe" "${1:-}"
  done
  exit
fi
tests=$PWD/native/tests
cd "$HOME"
if [[ $3 == --accessibility ]]; then
  # Enable AT-SPI only inside the private session bus and temporary profile.
  export GSETTINGS_BACKEND=memory
  gdbus call --session -d org.a11y.Bus -o /org/a11y/bus \
    -m org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled '<true>'
fi
if [[ -n ${CAPTURE_DIR:-} ]]; then
  CAPTURE_DIR=$CAPTURE_DIR/$(basename "$2")
  mkdir "$CAPTURE_DIR"
fi
capture() {
  if [[ -n ${CAPTURE_DIR:-} ]]; then
    import -window "$id" "$CAPTURE_DIR/native-$1.png"
  fi
}
openbox >openbox.log 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true' EXIT
if [[ $3 == --cancel ]]; then
  magick -size 6000x4000 gradient:blue-orange -depth 8 PNG32:source.png
elif [[ $3 == --timings ]]; then
  magick -size 3200x1600 xc:'#505050' -depth 8 PNG32:source.png
else
  magick -size 816x544 gradient:blue-orange -depth 8 PNG32:source.png
fi
launch(){
  "$2" "$HOME/source.png" >editor.log 2>&1 &
  pid=$!
  id=$(timeout 12 xdotool search --sync --onlyvisible --name '^Interference$' | head -1) || { cat editor.log; exit 1; }
  xdotool windowsize "$id" 1200 780 windowactivate --sync "$id"
  sleep .65
}
close(){
  xdotool key alt+F4
  wait "$pid"
}
click(){ xdotool mousemove --window "$id" "$1" "$2" click 1; sleep .2; }
shot(){
  sleep .45
  import -window "$id" -crop 816x544+72+122 "$1.png"
  magick "$1.png" -depth 8 rgb:"$1.rgb"
}
start_copy(){
  sleep .3
  click "$2" "$3"
  timeout 8 bash -c 'until xdotool getactivewindow getwindowname | grep -qv "^Interference$"; do sleep .1; done'
  sleep .5
  xdotool key ctrl+a
  xdotool type --delay 1 "$HOME/$1"
  xdotool key Return
}
copy(){
  start_copy "$@"
  for ((i=0;i<60;i++)); do test -s "$1" && break; sleep .1; done
  test -s "$1"
  magick identify -format '%m %wx%h\n' "$1"
}
launch "$@"
if [[ $3 == --accessibility ]]; then
  timeout 20 python3 "$tests/accessibility.py" "$(xdotool getwindowpid "$id")"
  close
  exit
fi
if [[ $3 == --cancel ]]; then
  mkdir output
  sha256sum source.png > source.sha256
  xdotool key ctrl+e
  start_copy output/cancel.png 685 520
  # Wait for the encoder's temporary file, not just the save dialog closing.
  timeout 8 bash -c 'until compgen -G "output/.tmp*" >/dev/null; do sleep .005; done'
  test "$(xdotool getactivewindow)" = "$id"
  close
  test -z "$(ls -A output)"
  sha256sum --check source.sha256
  log="$XDG_DATA_HOME/interferencenative/events.log"
  grep -q ' export_incomplete$' "$log"
  grep -q ' exit$' "$log"
  echo 'Close while writing PNG passed.'
  exit
fi
if [[ $3 == --timings ]]; then
  # Measure a complete keyboard edit, including event delivery, rendering,
  # texture upload, presentation and the X11 readback. Avoid neutral edits
  # which would switch directly to the cached original texture.
  click 1059 223
  read_frame() {
    import -window "$id" -crop 816x408+72+190 -depth 8 rgb:frame.rgb
  }
  for level in 1 2; do
    xdotool key Page_Up
    sleep .7
    read_frame
    cp frame.rgb "$level.rgb"
  done
  ! cmp -s 1.rgb 2.rgb || exit 1
  for ((i=0;i<20;i++)); do
    if ((i % 2)); then key=Page_Up; level=2; else key=Page_Down; level=1; fi
    start=$(date +%s%N)
    xdotool key --delay 0 "$key"
    until read_frame && cmp -s frame.rgb "$level.rgb"; do
      (( $(date +%s%N) - start < 3000000000 )) || exit 1
    done
    echo $(( $(date +%s%N) - start )) >> elapsed
  done
  sort -n elapsed | awk 'NR==10{a=$1} NR==11{b=$1} NR==19{printf "Exposure median %.1f ms, p95 %.1f ms\n", (a+b)/2e6, $1/1e6}'
  grep -E '^Vm(HWM|RSS):' "/proc/$(xdotool getwindowpid "$id")/status"
  close
  exit
fi
xdotool windowminimize --sync "$id"
timeout 5 "$2"
timeout 5 xdotool search --sync --onlyvisible --name '^Interference$' | grep -Fx "$id"
shot original
capture original
# Focus the neutral handle and make exactly one EV of adjustment.
click 1057 223
xdotool key Page_Up
shot changed
capture edited
! cmp -s original.rgb changed.rgb || exit 1
# Deliver the press and modifier releases in the same frame, even on a
# fast machine. The AppImage launcher can have a different PID.
batched_key() {
  if [[ $(xdotool getwindowpid "$id") != "$pid" ]]; then
    xdotool key "$1"
    return
  fi
  kill -STOP "$pid"
  xdotool key "$1" || { kill -CONT "$pid"; return 1; }
  kill -CONT "$pid"
}
batched_key ctrl+z
shot undo
cmp original.rgb undo.rgb
batched_key ctrl+shift+z
shot redo
cmp changed.rgb redo.rgb
# Ctrl+Z while the button is still down must cancel only this gesture.
xdotool mousemove --window "$id" 1057 269 mousedown 1
sleep .15
xdotool mousemove --window "$id" 1140 269
sleep .25
xdotool key ctrl+z
sleep .2
xdotool mouseup 1
shot interrupted
cmp changed.rgb interrupted.rgb
xdotool key ctrl+shift+z
shot after-interruption
cmp changed.rgb after-interruption.rgb
xdotool key ctrl+e
sleep .4
click 480 290
sleep .3
close
launch "$@"
shot restored
cmp changed.rgb restored.rgb
xdotool key ctrl+e
copy copy.png 685 520
magick copy.png -depth 8 rgb:copy.rgb
cmp changed.rgb copy.rgb || { cmp -l changed.rgb copy.rgb | head; exit 1; }
xdotool key ctrl+shift+s
sleep .4
click 680 362
copy copy.jpg 685 550
test "$(magick identify -format '%m %wx%h' copy.jpg)" = 'JPEG 816x544'
xdotool key c
sleep .3
click 1059 176
click 752 666
batched_key shift+Left
sleep .4
capture square
xdotool key ctrl+e
copy square.png 685 520
test "$(magick identify -format '%m %wx%h' square.png)" = 'PNG 534x534'
magick copy.png -crop 534x534+136+0 -depth 8 rgb:expected.rgb
magick square.png -depth 8 rgb:square.rgb
cmp expected.rgb square.rgb
if [[ -n ${CAPTURE_DIR:-} ]]; then
  cp source.png copy.png square.png "$CAPTURE_DIR/"
fi
# Reset stays reachable when the Crop section is collapsed.
click 963 137
click 1170 137
xdotool key a
shot reset
cmp changed.rgb reset.rgb
magick -size 816x544 xc:'#ff0000' -depth 8 PNG32:pasted.png
xclip -selection clipboard -target image/png -i pasted.png
xdotool keydown ctrl key v keyup ctrl
shot pasted-screen
magick pasted.png -depth 8 rgb:pasted.rgb
cmp pasted.rgb pasted-screen.rgb
xclip -selection clipboard -target image/png -i source.png
xdotool key v
shot plain-v
cmp pasted.rgb plain-v.rgb
xdotool key ctrl+v
shot pasted-again
cmp original.rgb pasted-again.rgb
timeout 5 "$2" "$HOME/pasted.png"
shot second-file
cmp pasted.rgb second-file.rgb
close
log="$XDG_DATA_HOME/interferencenative/events.log"
test "$(grep -c ' start$' "$log")" -eq 2
test "$(grep -c ' exit$' "$log")" -eq 2
! grep -Eq 'source|copy|pasted' "$log" || exit 1
echo 'Reactivation, log, Undo, Redo, Save, restore, PNG, JPEG, crop, reset and clipboard passed.'
