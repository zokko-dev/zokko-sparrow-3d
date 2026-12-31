#!/bin/bash
# Makes the files for GitHub Releases in release/: the GLB, a Blender file, FBX files and an Unreal Engine project.
# Needs macOS, Google Chrome, Blender 5.3, Unreal Engine 5.9, uv and a running `npm run dev`.
#   tools/release.sh [glb blend fbx unreal zip]     all steps when none is given
# WORK is the folder for everything in between. BLENDER and UE_ROOT say where the programs are.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/release"
work="${WORK:-$out/work}"
blender="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
engine="${UE_ROOT:-/Users/Shared/Epic Games/UE_5.9}/Engine"
name=sparrow-3d
blend="$work/$name-blender/sparrow.blend"
fbx="$work/$name-fbx"
lab="$work/$name-unreal"
mkdir -p "$out" "$work/log" "$(dirname "$blend")" "$fbx"

wait_all() { for p in "$@"; do wait "$p"; done; }
run_blender() { "$blender" -b "${@:2}" >"$work/log/$1.log" 2>&1 || { tail -20 "$work/log/$1.log"; return 1; }; }

scan() { uv run --quiet --python 3.12 --with zstandard python tools/scan.py "$@"; }

glb() { node tools/glb.mjs; }
blend() {
  run_blender blend --factory-startup --python-exit-code 1 --python tools/blender.py -- blend "$out" "$blend" "$fbx/textures" "$work/rates.json"
  rm -f "$blend"1
  scan clean "$work" "$blend"
}
fbx() {
  local jobs=() parts=5
  rm -rf "$fbx/anim" "$fbx/mesh"
  run_blender mesh "$blend" --python-exit-code 1 --python tools/blender.py -- mesh "$out" "$fbx" & jobs+=($!)
  for ((i = 0; i < parts; i++)); do
    run_blender "anim$i" "$blend" --python-exit-code 1 --python tools/blender.py -- anim "$fbx" "$i" "$parts" & jobs+=($!)
  done
  wait_all "${jobs[@]}"
  scan clean "$work" "$fbx"/*/*.fbx
}
unreal() {
  rm -rf "$lab"
  mkdir -p "$lab"
  cp -R tools/unreal/SparrowLab.uproject tools/unreal/Config "$lab/"
  SPARROW_FBX="$fbx" SPARROW_RATES="$work/rates.json" "$engine/Binaries/Mac/UnrealEditor-Cmd" "$lab/SparrowLab.uproject" \
    -run=pythonscript "-script=$PWD/tools/unreal/import.py" -EnablePlugins=PythonScriptPlugin,EditorScriptingUtilities \
    -unattended -nosplash -nosound -NoFocus -stdout -FullStdOutLogOutput -AllowCommandletRendering >"$work/log/unreal.log" 2>&1 || true
  grep -oE 'SPARROW .*' "$work/log/unreal.log" || true
  grep -q 'SPARROW DONE' "$work/log/unreal.log" || { grep -E 'Error|Traceback' "$work/log/unreal.log" | head -20; return 1; }
  scan clean "$work" "$lab"/Content/Sparrow/*/*.u*
}
zips() {
  local jobs=()
  for kind in blender fbx unreal; do
    cp LICENSE "tools/readme/$kind.txt" "$work/$name-$kind/"
    mv "$work/$name-$kind/$kind.txt" "$work/$name-$kind/README.txt"
    rm -f "$out/$name-$kind.zip"
    (cd "$work" && zip -qrX "$out/$name-$kind.zip" "$name-$kind" -x '*/Saved/*' '*/Intermediate/*' '*/DerivedDataCache/*' '*/Developers/*' '*/Collections/*' '*.DS_Store') & jobs+=($!)
  done
  wait_all "${jobs[@]}"
  scan check "$work" "$out"/*.zip "$out"/sparrow.glb
  ls -lh "$out"/*.zip "$out"/*.glb
}

for step in ${@:-glb blend fbx unreal zip}; do
  echo "== $step"
  case $step in
    glb) glb ;;
    blend) blend ;;
    fbx) fbx ;;
    unreal) unreal ;;
    zip) zips ;;
    *) echo "No such step: $step" >&2; exit 2 ;;
  esac
done
