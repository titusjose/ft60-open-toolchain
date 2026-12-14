#!/bin/bash
# Dump the libsdcc startup object (idata.o): symbols, relocations, sections.
G=$HOME/fmdtc/root/usr/bin
W=$(mktemp -d); cd "$W"
cp "/mnt/d/Program Files/SDCC/lib/pic14/libsdcc.lib" .
$G/gplib -x libsdcc.lib; ls | head -3
$G/gpvo libsdcc_a-idata.o | grep -v "^ *$" | sed -n '/Section Header/,$p' | head -150
