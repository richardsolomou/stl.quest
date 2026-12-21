# syntax=docker/dockerfile:1
ARG UBUNTU=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

# The engine is unpacked on the build machine, never run, so either architecture's image builds anywhere.
FROM --platform=$BUILDPLATFORM ${UBUNTU} AS engine
ARG TARGETARCH
ARG ORCA_VERSION=2.5.4
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl squashfs-tools && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) asset=OrcaSlicer_Linux_AppImage_Ubuntu2404_V${ORCA_VERSION}.AppImage; sum=aea86c5739040cec064a9e39b60ed3ac2eaa9e8955d2f5a72a2dc021cb91f594 ;; \
      arm64) asset=OrcaSlicer_Linux_AppImage_Ubuntu2404_aarch64_V${ORCA_VERSION}.AppImage; sum=e776090e702561546c2efb37f87de89622e966005c461285238417a09b072ec1 ;; \
      *) echo "no OrcaSlicer build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSLo orca.AppImage "https://github.com/OrcaSlicer/OrcaSlicer/releases/download/v${ORCA_VERSION}/${asset}"; \
    echo "$sum  orca.AppImage" | sha256sum -c -; \
    # An AppImage is a small ELF runtime with the application's squashfs right after its section headers.
    shoff=$(od -An -t u8 -j 40 -N 8 orca.AppImage | tr -d ' '); \
    shentsize=$(od -An -t u2 -j 58 -N 2 orca.AppImage | tr -d ' '); \
    shnum=$(od -An -t u2 -j 60 -N 2 orca.AppImage | tr -d ' '); \
    offset=$((shoff + shentsize * shnum)); \
    test "$(od -An -c -j "$offset" -N 4 orca.AppImage | tr -d ' ')" = hsqs; \
    unsquashfs -q -no-xattrs -d /opt/orca -o "$offset" orca.AppImage; \
    chmod -R a+rX /opt/orca; \
    # The engine's embedded Python runs pipeline plugins, which an estimate never uses: without its standard library, none can start.
    rm -rf /opt/orca/lib/python; \
    curl -fsSLo OrcaSlicer-${ORCA_VERSION}.tar.gz "https://github.com/OrcaSlicer/OrcaSlicer/archive/refs/tags/v${ORCA_VERSION}.tar.gz"; \
    echo "ad7cd914c98f879152ed85c90e36209cd922ee88c19f8bee56d98171e817290d  OrcaSlicer-${ORCA_VERSION}.tar.gz" | sha256sum -c -; \
    tar xzf OrcaSlicer-${ORCA_VERSION}.tar.gz OrcaSlicer-${ORCA_VERSION}/resources/profiles OrcaSlicer-${ORCA_VERSION}/LICENSE.txt; \
    mv OrcaSlicer-${ORCA_VERSION}/resources/profiles /opt/orca-profiles; chmod -R a+rX /opt/orca-profiles; \
    mkdir -p /opt/source /opt/licenses; mv OrcaSlicer-${ORCA_VERSION}.tar.gz /opt/source/; \
    mv OrcaSlicer-${ORCA_VERSION}/LICENSE.txt /opt/licenses/OrcaSlicer.LICENSE.txt; \
    printf '%s  %s\n' "$sum" "$asset" > /opt/source/SHA256SUMS; \
    cd /opt/source && sha256sum OrcaSlicer-${ORCA_VERSION}.tar.gz >> SHA256SUMS

FROM ${UBUNTU}
ARG ORCA_VERSION=2.5.4
LABEL org.opencontainers.image.title="STL Quest slicer worker" \
      org.opencontainers.image.description="Estimates STL Quest prints with a slicer engine and operator-approved presets. It never makes the files you print." \
      org.opencontainers.image.licenses="AGPL-3.0-only AND AGPL-3.0-or-later" \
      org.opencontainers.image.source="https://github.com/richardsolomou/stl.quest"
RUN apt-get update && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-0 libopengl0 libglu1-mesa libsecret-1-0 libnss3 libgomp1 libasound2t64 libdbus-1-3 \
      libgtk-3-0t64 libgl1 libgstreamer1.0-0 libgstreamer-plugins-base1.0-0 libsm6 libice6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 /usr/local/LICENSE /usr/share/slicer-worker/licenses/node.LICENSE
COPY --from=engine /opt/orca /opt/orca
COPY --from=engine /opt/orca-profiles /opt/orca-profiles
COPY --from=engine /opt/source /usr/share/slicer-worker/source
COPY --from=engine /opt/licenses /usr/share/slicer-worker/licenses
COPY worker.ts engine.ts contract.ts fixtures.ts NOTICE.md /app/
RUN mkdir -p /usr/share/slicer-worker && dpkg-query -W -f '${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\n' > /usr/share/slicer-worker/packages.tsv
WORKDIR /app
ENV NODE_ENV=production ORCA_VERSION=${ORCA_VERSION} ORCA_SLICER=/opt/orca/AppRun ORCA_PROFILES=/opt/orca-profiles
USER ubuntu
CMD ["node", "worker.ts"]
