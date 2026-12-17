#!/bin/bash
# ft60cc: open-source C toolchain for FMD FT60F01X.
#   C --(sdcc -mpic14, custom device)--> PIC14 asm --(gpasm/gplink)--> PIC14 hex
#     --(fmdconv: opcode re-encoding)--> FMD hex
#
# usage: scripts/ft60cc.sh -o out/app main.c [more.c ...]
# env:   SDCC      sdcc binary            (default: Windows SDCC 4.6 via WSL interop, else `sdcc`)
#        SDCCLIB   dir with pic14 libsdcc.lib
#        GPUTILS   dir with gpasm/gplink  (default: ~/fmdtc/root/usr/bin from wsl_fetch_tools.sh)
#        FMD_RTLIB prebuilt libfmdrt.lib (default: assemble sdk/ft60f01x/rt/*.asm on every build)
#        FMD_PYTHON how to run the Python passes (default python3; the dev environment's image uses fmdpy)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="$ROOT/sdk/ft60f01x"
CHIP=ft60f01x
GPASM_PROC=16f684            # gpasm only needs "some 2-bank 14-bit part"; linker script defines the real map

# Tool discovery: a pic14-capable sdcc on PATH (toolchain/Dockerfile image) wins; else the Windows SDCC
# install via WSL interop. gputils: PATH, else the user-space extraction from scripts/wsl_fetch_tools.sh.
if [ -z "${SDCC:-}" ]; then
  if command -v sdcc >/dev/null && sdcc --version 2>/dev/null | grep -q pic14; then SDCC=sdcc
  elif [ -x "/mnt/d/Program Files/SDCC/bin/sdcc.exe" ]; then SDCC="/mnt/d/Program Files/SDCC/bin/sdcc.exe"
  else echo "ft60cc: no pic14-capable sdcc (build toolchain/Dockerfile)" >&2; exit 1; fi
fi
SDCCLIB="${SDCCLIB:-/mnt/d/Program Files/SDCC/lib/pic14}"     # optional: only needed for float etc.
if [ -z "${GPUTILS:-}" ]; then
  if command -v gpasm >/dev/null; then GPUTILS="$(dirname "$(command -v gpasm)")"; else GPUTILS="$HOME/fmdtc/root/usr/bin"; fi
fi
export GPUTILS_HEADER_PATH="${GPUTILS_HEADER_PATH:-$(dirname "$GPUTILS")/share/gputils/header}"
export GPUTILS_LKR_PATH="${GPUTILS_LKR_PATH:-$(dirname "$GPUTILS")/share/gputils/lkr}"

OUT=app
SRCS=()
while [ $# -gt 0 ]; do
  case "$1" in
    -o) OUT="$2"; shift 2 ;;
    *)  SRCS+=("$1"); shift ;;
  esac
done
[ ${#SRCS[@]} -gt 0 ] || { echo "usage: $0 -o out/app main.c [...]" >&2; exit 2; }

BUILD="$(dirname "$OUT")/build"
mkdir -p "$BUILD"
# sdcc.exe (Windows) needs relative paths; compute them from $PWD
rel() { case "$SDCC" in *.exe) python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1]))' "$1" ;; *) echo "$1" ;; esac; }

# gpasm -q also hides errors: on failure, show the error lines and stop
asm1() { "$GPUTILS/gpasm" -q "$@" || { "$GPUTILS/gpasm" "$@" 2>&1 | grep -E 'Error|error' >&2; exit 1; }; }

OBJS=()
ASMS=()
for src in "${SRCS[@]}" "$SDK/$CHIP.c"; do
  base="$(basename "${src%.c}")"
  asm="$BUILD/$base.asm"
  "$SDCC" -mpic14 -p$CHIP --no-warn-non-free -I"$(rel "$SDK")" -S "$(rel "$src")" -o "$(rel "$asm")"
  sed -i "s/^\tlist\tp=$CHIP/\tlist\tp=$GPASM_PROC/" "$asm"
  ASMS+=("$asm")
done

# whole-program passes on the SDCC assembly, then assemble
# (tools/fmdpasses.py: peephole, initgen, overlay, then bankopt on every file, in one Python process)
if [ -z "${FMD_NOOPT:-}" ]; then
  ${FMD_PYTHON:-python3} "$ROOT/tools/fmdpasses.py" "$BUILD" "$SDK" "${ASMS[@]}" ${FMD_VERBOSE:+--stats} >/dev/null
  ASMS+=("$BUILD/fmd_ovl.asm")
fi
for asm in "${ASMS[@]}"; do
  o="${asm%.asm}.o"
  asm1 -c -p p$GPASM_PROC -I "$SDK" -o "$o" "$asm"
  OBJS+=("$o")
done

LIBS=()
# minimal startup (replaces libsdcc's generic one); copies initialised data only if there is any
if [ -z "${FMD_NOOPT:-}" ]; then
  CRT0_DEFS=()
  if grep -qE '^[^;[:space:]]+[[:space:]]+idata\b' "$BUILD"/*.asm; then CRT0_DEFS+=(-D CRT0_CINIT); fi
  if [ -s "$BUILD/fmd_init.inc" ]; then CRT0_DEFS+=(-D CRT0_INIT); fi
  if [ -s "$BUILD/fmd_crt0.def" ]; then CRT0_DEFS+=(-D CRT0_NOCLEAR); fi
  asm1 -c -p p$GPASM_PROC ${CRT0_DEFS[@]+"${CRT0_DEFS[@]}"} -I "$SDK" -I "$BUILD" -o "$BUILD/crt0.o" "$SDK/crt0.asm"
  OBJS=("$BUILD/crt0.o" "${OBJS[@]}")
  # hand-written arithmetic runtime: one member per routine, searched before libsdcc.lib
  # (FMD_RTLIB: a prebuilt copy, as in the dev environment's Linux image; saves ~35 gpasm runs)
  if [ -n "${FMD_RTLIB:-}" ] && [ -f "$FMD_RTLIB" ]; then
  LIBS=("$FMD_RTLIB")
  else
  mkdir -p "$BUILD/rt"
  RT=()
  for f in "$SDK"/rt/*.asm; do
    o="$BUILD/rt/$(basename "${f%.asm}").o"
    asm1 -c -p p$GPASM_PROC -I "$SDK" -I "$SDK/rt" -o "$o" "$f"
    RT+=("$o")
  done
  rm -f "$BUILD/libfmdrt.lib"
  "$GPUTILS/gplib" -c "$BUILD/libfmdrt.lib" "${RT[@]}"
  LIBS=("$BUILD/libfmdrt.lib")
  fi
fi

SDCCLIB_FILE=""
[ -f "$SDCCLIB/libsdcc.lib" ] && SDCCLIB_FILE="$SDCCLIB/libsdcc.lib"
# libsdcc.lib objects are tagged for a different PIC; that warning is harmless here.
"$GPUTILS/gplink" -s "$SDK/$CHIP.lkr" -m -o "$BUILD/$(basename "$OUT").pic14.hex" \
    "${OBJS[@]}" ${LIBS[@]+"${LIBS[@]}"} ${SDCCLIB_FILE:+"$SDCCLIB_FILE"} 2>&1 | { grep -v "Processor mismatch" || true; }
[ "${PIPESTATUS[0]}" -eq 0 ] || { echo "ft60cc: link failed (program does not fit FT60F01X: 1K words ROM, 48+16 bytes RAM?)" >&2; exit 1; }

${FMD_PYTHON:-python3} "$ROOT/tools/fmdconv.py" "$BUILD/$(basename "$OUT").pic14.hex" "$OUT.hex"
echo "map: $BUILD/$(basename "$OUT").pic14.map"
