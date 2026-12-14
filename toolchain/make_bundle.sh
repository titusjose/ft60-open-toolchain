#!/bin/bash
# Runs inside the ft60cc image (amd64 or arm64). Writes /out/ft60cc-<arch>.tar.gz:
#   opt/sdcc/...          SDCC (pic14 only), at its configured prefix
#   opt/ft60cc/install.sh  offline installer
#   opt/ft60cc/debs/*.deb            gputils + python3 and their dependencies (apt-get download)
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
cat > "$stage/install.sh" <<'EOS'
#!/bin/bash
# Offline install of the bundled debs. apt sees only the bundle (empty package lists: otherwise it prefers to
# download the same versions from the mirror) and orders them (dpkg -i trips on pre-depends). Packages the
# system already has are kept; only if that fails are differing versions (e.g. a newer libc6) installed too.
set -e
cd /opt/ft60cc/debs
missing=(); differ=()
for f in *.deb; do
  pkg=$(dpkg-deb -f "$f" Package); ver=$(dpkg-deb -f "$f" Version)
  st=$(dpkg-query -W -f '${Status} ${Version}' "$pkg" 2>/dev/null || true)
  case "$st" in
    "install ok installed $ver") ;;
    "install ok installed "*) differ+=("$PWD/$f") ;;
    *) missing+=("$PWD/$f") ;;
  esac
done
lists=$(mktemp -d); mkdir -p "$lists/partial" "$lists/parts"; : > "$lists/sources.list"
inst() { DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
           -o Dir::State::Lists="$lists" -o Dir::Cache::pkgcache="" -o Dir::Cache::srcpkgcache="" -o Dir::Etc::SourceList="$lists/sources.list" -o Dir::Etc::SourceParts="$lists/parts" "$@" \
           >>/tmp/fmdcc-install.log 2>&1; }
if [ ${#missing[@]} -gt 0 ]; then
  inst "${missing[@]}" || inst "${missing[@]}" "${differ[@]}" || { cat /tmp/fmdcc-install.log; exit 1; }
fi
rm -rf "$lists"
ln -sf /opt/sdcc/bin/sdcc /usr/local/bin/sdcc
EOS
chmod +x "$stage/install.sh"
cd /work
cp -a scripts tools sdk "$stage/fmd/"
rm -rf "$stage/fmd/tools/__pycache__" "$stage/fmd/tools/re_fmdlink"
mkdir -p "$(dirname "$stage")/sdcc" && cp -a /opt/sdcc/. "$(dirname "$stage")/sdcc/"    # same prefix it was configured with
tar czf "/out/ft60cc-$arch.tar.gz" -C "$(dirname "$(dirname "$stage")")" opt
ls -la "/out/ft60cc-$arch.tar.gz"; ls "$stage/debs" | wc -l
