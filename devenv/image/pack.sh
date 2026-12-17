#!/bin/sh
# pack.sh STAGE OUT: turn the staged aarch64 root into OUT/fmd.erofs, an
# unkernel distro image (an erofs file system labelled "kwroot").
#
# What unkernel's base system expects from a distro image
# (https://docs.unkernel.dev/sdk/disks, "Your own distro image"):
#   - /bin/sh and an executable /sbin/init (busybox init + our /etc/inittab,
#     which runs /usr/lib/kw/rc and keeps `kwbox tty serve` running: both
#     come from the base layer, the image must NOT carry them)
#   - /usr/lib/kw-distro (a name) and /usr/lib/kw-image (an id)
#   - optionally the account "user" (uid 1000) with password-less sudo
set -eu
stage=$1
out=$2
mkdir -p "$out"

# Leftovers of the container runtime.
for f in etc/hostname etc/hosts etc/resolv.conf; do : > "$stage/$f"; done
echo localhost > "$stage/etc/hostname"
printf '127.0.0.1\tlocalhost\n::1\tlocalhost\n' > "$stage/etc/hosts"
rm -rf "$stage"/tmp/* "$stage"/run/* "$stage"/var/cache/apk/* "$stage"/root/.cache "$stage"/.dockerenv
for d in proc sys dev tmp run; do mkdir -p "$stage/$d"; done
chmod 1777 "$stage/tmp"

# The kw files of our rootfs/ overlay.
chmod 755 "$stage"/usr/local/sbin/poweroff "$stage"/usr/local/sbin/halt "$stage"/usr/local/sbin/reboot \
	"$stage"/usr/local/bin/* 2>/dev/null || true
chmod 400 "$stage/etc/doas.d/kw-user.conf"
[ -x "$stage/opt/sdcc/bin/sdcc" ] || { echo "pack: /opt/sdcc/bin/sdcc is missing" >&2; exit 1; }
grep -qx hvc0 "$stage/etc/securetty" 2>/dev/null || echo hvc0 >> "$stage/etc/securetty"
echo fmd > "$stage/usr/lib/kw-distro"

# The image's user: "user", uid/gid 1000, password-less doas (sudo shim).
if ! grep -q '^user:' "$stage/etc/passwd"; then
	echo "user:x:1000:1000::/home/user:/bin/bash" >> "$stage/etc/passwd"
	echo "user:x:1000:" >> "$stage/etc/group"
	lastchg=$(awk -F: '$1 == "root" { print $3 }' "$stage/etc/shadow")
	echo "user:*:${lastchg:-0}:0:99999:7:::" >> "$stage/etc/shadow"
	for g in wheel audio video input users dialout; do
		grep -q "^$g:" "$stage/etc/group" || continue
		awk -F: -v OFS=: -v g="$g" '$1 == g { $4 = $4 == "" ? "user" : $4 ",user" } { print }' \
			"$stage/etc/group" > "$stage/etc/group.kw"
		cat "$stage/etc/group.kw" > "$stage/etc/group"
		rm "$stage/etc/group.kw"
	done
fi
mkdir -p "$stage/home/user"
[ ! -d "$stage/etc/skel" ] || cp -a "$stage/etc/skel/." "$stage/home/user/"
chown -R 1000:1000 "$stage/home/user"
chmod 700 "$stage/home/user"
mkdir -p "$stage/workspace"
chown 1000:1000 "$stage/workspace"

# An id that changes with the content: the data disk (if any) keys the
# distro's changes by it.
id=$(cd "$stage" && find . -xdev \( -type f -o -type l \) -printf '%P %s %m %U\n' | LC_ALL=C sort | sha256sum | cut -c1-16)
echo "fmd-$id" > "$stage/usr/lib/kw-image"
echo "fmd-$id" > "$out/fmd.id"

# Pack (EROFS_COMPRESS and EROFS_EXTRA: see the Dockerfile). -T0 gives every file the
# same timestamp, so an identical tree gives an identical image.
mkfs.erofs -z"${EROFS_COMPRESS:-lz4hc,12}" ${EROFS_EXTRA:-} -T0 -L kwroot "$out/fmd.erofs" "$stage"
ls -l "$out/fmd.erofs"
sha256sum "$out/fmd.erofs" | cut -d' ' -f1 > "$out/fmd.sha256"
