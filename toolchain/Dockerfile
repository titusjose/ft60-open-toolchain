# Self-contained open FMD toolchain: SDCC (pic14 back-end only) built from source + gputils + Python.
# Debian's own sdcc package is compiled without pic14, so it can't be used.
# Builds for linux/amd64 and linux/arm64 (unkernel runs arm64 user space):
#   docker build -t ft60cc toolchain
#   docker buildx build --platform linux/arm64 -t ft60cc:arm64 --load toolchain
# The SDCC build stage always runs natively and cross-compiles for other targets (an emulated C++ build
# takes hours); only the small runtime stage runs as the target architecture.
FROM --platform=$BUILDPLATFORM debian:trixie-slim AS build
ARG SDCC_VERSION=4.6.0
ARG TARGETARCH
ARG BUILDARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential flex bison libboost-dev texinfo zlib1g-dev curl ca-certificates bzip2 \
    && if [ "$TARGETARCH" != "$BUILDARCH" ]; then dpkg --add-architecture $TARGETARCH && apt-get update \
         && apt-get install -y --no-install-recommends crossbuild-essential-$TARGETARCH zlib1g-dev:$TARGETARCH; fi \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN curl -fsSL -o sdcc.tar.bz2 "https://downloads.sourceforge.net/project/sdcc/sdcc/${SDCC_VERSION}/sdcc-src-${SDCC_VERSION}.tar.bz2" \
    && tar xjf sdcc.tar.bz2 && rm sdcc.tar.bz2
RUN case "$TARGETARCH" in amd64) T=x86_64-linux-gnu;; arm64) T=aarch64-linux-gnu;; *) T=;; esac; \
    HOST=; if [ "$TARGETARCH" != "$BUILDARCH" ]; then HOST="--host=$T"; fi; \
    cd sdcc-${SDCC_VERSION} && ./configure --prefix=/opt/sdcc $HOST \
        --disable-mcs51-port --disable-z80-port --disable-z180-port --disable-r2k-port --disable-r2ka-port \
        --disable-r3ka-port --disable-r4k-port --disable-r5k-port --disable-r6k-port --disable-sm83-port \
        --disable-tlcs90-port --disable-ez80_z80-port --disable-z80n-port --disable-r800-port \
        --disable-ds390-port --disable-ds400-port --disable-hc08-port --disable-s08-port --disable-stm8-port \
        --disable-pdk13-port --disable-pdk14-port --disable-pdk15-port --disable-pdk16-port \
        --disable-mos6502-port --disable-mos65c02-port --disable-f8-port --disable-f8l-port \
        --disable-pic16-port --enable-pic14-port \
        --disable-ucsim --disable-sdcdb --disable-device-lib --disable-non-free \
    && make -j"$(nproc)" && make install

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends gputils python3 bash \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/sdcc /opt/sdcc
ENV PATH=/opt/sdcc/bin:$PATH
WORKDIR /work
