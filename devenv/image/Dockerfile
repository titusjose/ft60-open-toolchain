# syntax=docker/dockerfile:1.7
#
# fmd.erofs: a minimal aarch64 Linux userland for unkernel (https://unkernel.dev) with the open FMD
# FT60F01X toolchain:
#
#   SDCC (pic14 back-end only) and gputils, built from source as static aarch64 programs
#   python3, make, bash
#   the toolchain of this repository in /opt/ft60cc: scripts/ft60cc.sh, tools/*.py (optimisation
#   passes, fmdconv, fmddis, fmdsim), sdk/ft60f01x (header, runtime, linker script, startup)
#   the runtime library prebuilt (/opt/ft60cc/lib/libfmdrt.lib) so a build assembles only the project
#
# The image is an erofs file system labelled "kwroot" that unkernel's base system mounts read-only under
# an overlay root.
#
# Build (from devenv/):   npm run image
#   = docker buildx build -f image/Dockerfile --build-context fmd=.. --output type=local,dest=dist/images image
#
# Needs Docker with arm64 emulation (Docker Desktop has it). The compilers are cross-compiled natively
# (an emulated C++ build takes hours); only the small Alpine stage runs emulated.

ARG ALPINE_VERSION=3.24
ARG SDCC_VERSION=4.6.0
ARG GPUTILS_VERSION=1.5.2
ARG EROFS_COMPRESS=lzma,level=9
ARG EROFS_EXTRA="-C65536 -Eztailpacking,fragments"

# ---------------------------------------------------------------------------
# 1. SDCC and gputils, cross-compiled for aarch64 and linked statically (they run on Alpine's musl)
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM debian:trixie-slim AS tools
ARG SDCC_VERSION
ARG GPUTILS_VERSION
RUN dpkg --add-architecture arm64 && apt-get update && apt-get install -y --no-install-recommends \
        build-essential flex bison libboost-dev texinfo curl ca-certificates bzip2 \
        crossbuild-essential-arm64 zlib1g-dev:arm64 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN curl -fsSL -o sdcc.tar.bz2 "https://downloads.sourceforge.net/project/sdcc/sdcc/${SDCC_VERSION}/sdcc-src-${SDCC_VERSION}.tar.bz2" \
    && tar xjf sdcc.tar.bz2 && rm sdcc.tar.bz2 \
    && curl -fsSL -o gputils.tar.bz2 "https://downloads.sourceforge.net/project/gputils/gputils/1.5.0/gputils-${GPUTILS_VERSION}.tar.bz2" \
    && tar xjf gputils.tar.bz2 && rm gputils.tar.bz2
RUN cd sdcc-${SDCC_VERSION} && ./configure --prefix=/opt/sdcc --host=aarch64-linux-gnu LDFLAGS=-static \
        --disable-mcs51-port --disable-z80-port --disable-z180-port --disable-r2k-port --disable-r2ka-port \
        --disable-r3ka-port --disable-r4k-port --disable-r5k-port --disable-r6k-port --disable-sm83-port \
        --disable-tlcs90-port --disable-ez80_z80-port --disable-z80n-port --disable-r800-port \
        --disable-ds390-port --disable-ds400-port --disable-hc08-port --disable-s08-port --disable-stm8-port \
        --disable-pdk13-port --disable-pdk14-port --disable-pdk15-port --disable-pdk16-port \
        --disable-mos6502-port --disable-mos65c02-port --disable-f8-port --disable-f8l-port \
        --disable-pic16-port --enable-pic14-port \
        --disable-ucsim --disable-sdcdb --disable-device-lib --disable-non-free \
    && make -j"$(nproc)" && make install \
    && aarch64-linux-gnu-strip /opt/sdcc/bin/* /opt/sdcc/libexec/sdcc/* 2>/dev/null || true
RUN cd gputils-${GPUTILS_VERSION} && ./configure --prefix=/opt/gputils --host=aarch64-linux-gnu LDFLAGS=-static \
        --disable-html-doc \
    && make -j"$(nproc)" && make install \
    && aarch64-linux-gnu-strip /opt/gputils/bin/* \
    && rm -rf /opt/gputils/share/man /opt/gputils/share/doc /opt/sdcc/share/man /opt/sdcc/share/doc

# ---------------------------------------------------------------------------
# 2. The aarch64 userland (runs under qemu on an x86 host)
# ---------------------------------------------------------------------------
FROM --platform=linux/arm64 alpine:${ALPINE_VERSION} AS rootfs
RUN apk add --no-cache python3 make bash doas doas-sudo-shim
COPY --from=tools /opt/sdcc /opt/sdcc
COPY --from=tools /opt/gputils /opt/gputils
COPY --from=fmd scripts/ft60cc.sh /opt/ft60cc/scripts/
COPY --from=fmd tools /opt/ft60cc/tools
COPY --from=fmd sdk /opt/ft60cc/sdk
COPY --from=fmd examples /opt/ft60cc/examples
RUN set -eu; \
    rm -rf /opt/ft60cc/tools/re_fmdlink /opt/ft60cc/tools/re_wchlink /opt/ft60cc/tools/__pycache__ \
           /opt/ft60cc/examples/*/out; \
    for t in sdcc sdcpp; do ln -sf /opt/sdcc/bin/$t /usr/local/bin/$t; done; \
    for t in gpasm gplink gplib; do ln -sf /opt/gputils/bin/$t /usr/local/bin/$t; done; \
    sdcc --version | head -1; gpasm -v; \
    # the runtime library, prebuilt (ft60cc.sh uses it when FMD_RTLIB is set)
    mkdir -p /opt/ft60cc/lib /tmp/rt; \
    for f in /opt/ft60cc/sdk/ft60f01x/rt/*.asm; do \
        gpasm -q -c -p p16f684 -I /opt/ft60cc/sdk/ft60f01x -I /opt/ft60cc/sdk/ft60f01x/rt \
              -o /tmp/rt/$(basename ${f%.asm}).o "$f"; \
    done; \
    gplib -c /opt/ft60cc/lib/libfmdrt.lib /tmp/rt/*.o; rm -rf /tmp/rt; \
    # smoke test: blink builds and the result disassembles
    cd /tmp && bash /opt/ft60cc/scripts/ft60cc.sh -o /tmp/b/blink /opt/ft60cc/examples/blink/main.c \
    && python3 /opt/ft60cc/tools/fmddis.py /tmp/b/blink.hex | head -3 && rm -rf /tmp/b
COPY rootfs/ /
RUN set -eu; py=$(python3 -c 'import sysconfig; print(sysconfig.get_paths()["stdlib"])'); \
    rm -rf "$py"/ensurepip "$py"/idlelib "$py"/tkinter "$py"/turtledemo "$py"/pydoc_data "$py"/test \
           "$py"/unittest/test "$py"/lib2to3 "$py"/sqlite3 "$py"/lib-dynload/_sqlite3* "$py"/lib-dynload/_test* \
           "$py"/lib-dynload/_codecs_* "$py"/lib-dynload/_ssl* "$py"/lib-dynload/_hashlib* \
           /usr/lib/libssl.so* /usr/lib/libcrypto.so* /usr/lib/libsqlite3.so* /usr/lib/engines-3 /usr/lib/ossl-modules \
           /etc/ssl /sbin/apk /usr/lib/libapk.so* /lib/apk /usr/lib/apk /etc/apk /usr/share/apk \
           /usr/share/man /usr/share/doc /usr/share/info /var/cache/apk/* /root/.cache; \
    find / -xdev -name '__pycache__' -type d -prune -exec rm -rf {} +; \
    python3 -m compileall -q -j0 --invalidation-mode unchecked-hash "$py" /opt/ft60cc/tools >/dev/null || true; \
    chmod 755 /usr/local/bin/*; \
    # the same build through fmd-pyserver (fmdpy) must give the same HEX
    cd /tmp && ft60cc -o /tmp/b/blink /opt/ft60cc/examples/blink/main.c \
    && fmd-pyserver --daemon && for i in 1 2 3 4 5 6 7 8 9 10; do [ -s /tmp/fmd-py.pid ] && break; sleep 1; done \
    && FMD_PYTHON=fmdpy ft60cc -o /tmp/c/blink /opt/ft60cc/examples/blink/main.c \
    && cmp /tmp/b/blink.hex /tmp/c/blink.hex && echo "fmdpy: same HEX" \
    && kill "$(cat /tmp/fmd-py.pid)" && rm -rf /tmp/b /tmp/c /tmp/fmd-py.* /tmp/fmdpy.*

# ---------------------------------------------------------------------------
# 3. Stage the root for unkernel and pack it as erofs
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM debian:trixie-slim AS pack
ARG EROFS_COMPRESS
ARG EROFS_EXTRA
ENV EROFS_COMPRESS=${EROFS_COMPRESS} EROFS_EXTRA=${EROFS_EXTRA}
RUN apt-get update && apt-get install -y --no-install-recommends erofs-utils && rm -rf /var/lib/apt/lists/*
COPY --from=rootfs / /stage/
COPY pack.sh /pack.sh
RUN sh /pack.sh /stage /out

FROM scratch AS export
COPY --from=pack /out/ /
