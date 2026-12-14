#!/bin/bash
# Fetch gputils + sdcc from the Ubuntu archive and unpack locally (no root needed).
set -e
TC=${TC:-$HOME/fmdtc}
mkdir -p "$TC/debs" "$TC/root"
cd "$TC/debs"
[ -n "$(ls *.deb 2>/dev/null)" ] || apt-get download gputils gputils-common sdcc sdcc-libraries
for d in *.deb; do dpkg -x "$d" "$TC/root"; done
ls "$TC/root/usr/bin"
ls "$TC/root/usr/share/sdcc/lib" || true
ls "$TC/root/usr/share/sdcc/lib/pic14" || true
