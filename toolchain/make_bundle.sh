#!/bin/bash
# Runs inside the ft60cc image (amd64 or arm64). Writes /out/ft60cc-<arch>.tar.gz:
#   opt/sdcc/...          SDCC (pic14 only), at its configured prefix
#   opt/ft60cc/install.sh  offline installer
#   opt/ft60cc/root.tar    gputils + python3 (+ deps) pre-extracted, .pyc compiled; KEEP_DEBS=1 adds debs/*.deb
#   opt/ft60cc/fmd/                 our scripts, tools and SDK (copied from /work)
# A plain Debian trixie (e.g. unkernel's "debian" image) installs it with:
#   sudo tar xzf ft60cc-*.tar.gz -C / --no-same-owner && sudo /opt/ft60cc/install.sh
set -euo pipefail
arch=$(dpkg --print-architecture)
stage=$(mktemp -d)/opt/ft60cc
mkdir -p "$stage/debs" "$stage/fmd"
cd "$stage/debs"
apt-get update -qq
pkgs=$(apt-cache depends --recurse --no-recommends --no-suggests --no-conflicts --no-breaks --no-replaces \
        --no-enhances gputils python3 | grep '^[a-z]' | sort -u)
apt-get download $pkgs >/dev/null 2>&1 || true
# Pre-extract every package that isn't Priority: required (libc6, dpkg, tar... are on any Debian), and compile
# the Python stdlib's .pyc here: installing is then one tar, instead of dpkg + maintainer scripts in WASM (85 s).
root=$(mktemp -d)
for f in *.deb; do
  [ "$(dpkg-deb -f "$f" Priority)" = required ] && continue
  dpkg-deb -x "$f" "$root"
done
python3 -m compileall -q -j0 "$root/usr/lib/python3.13" >/dev/null 2>&1 || true
rm -rf "$root/usr/share/doc" "$root/usr/share/man" "$root/usr/share/locale" "$root/usr/share/lintian"
tar cf "$stage/root.tar" -C "$root" .
rm -rf "$root"
[ "${KEEP_DEBS:-0}" = 1 ] || rm -rf "$stage/debs"      # KEEP_DEBS=1: also ship the .debs (install.sh --dpkg)
cat > "$stage/install.sh" <<'EOS'
#!/bin/bash
# Fast offline install: files from the pre-extracted packages, never replacing files the system already has.
# (--dpkg: install the bundled .deb files with apt instead, if dpkg's database should know about them.)
set -e
if [ "$1" = --dpkg ]; then
  cd /opt/ft60cc/debs
  lists=$(mktemp -d); mkdir -p "$lists/partial" "$lists/parts"; : > "$lists/sources.list"
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -o Dir::State::Lists="$lists" \
    -o Dir::Cache::pkgcache="" -o Dir::Cache::srcpkgcache="" -o Dir::Etc::SourceList="$lists/sources.list" \
    -o Dir::Etc::SourceParts="$lists/parts" "$PWD"/*.deb
  rm -rf "$lists"
else
  tar xf /opt/ft60cc/root.tar -C / --skip-old-files --no-same-owner
  ldconfig
fi
ln -sf /opt/sdcc/bin/sdcc /usr/local/bin/sdcc
EOS
chmod +x "$stage/install.sh"
cd /work
cp -a scripts tools sdk "$stage/fmd/"
rm -rf "$stage/fmd/tools/__pycache__" "$stage/fmd/tools/re_fmdlink"
mkdir -p "$(dirname "$stage")/sdcc" && cp -a /opt/sdcc/. "$(dirname "$stage")/sdcc/"    # same prefix it was configured with
tar czf "/out/ft60cc-$arch.tar.gz" -C "$(dirname "$(dirname "$stage")")" opt
ls -la "/out/ft60cc-$arch.tar.gz"
