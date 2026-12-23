FROM --platform=linux/amd64 docker.io/library/buildpack-deps:bookworm-curl@sha256:d1f028369772013fe9aa1634329843d4ad1a6f22ab0b265f752cea293bbaedae

ARG TARGETARCH
LABEL org.opencontainers.image.version="1.1.1"
ENV ARDUINO_CLI_VERSION=1.5.1 \
    ARDUINO_CLI_SHA256=28a8e119c498a25607821c36cb2dc49e8463941b261a0d99091baa7bc692dd2b \
    ARDUINO_AVR_VERSION=1.8.8 \
    HOME=/home/arduino

RUN set -eu; \
    test "$TARGETARCH" = amd64; \
    groupadd --gid 1000 arduino; \
    useradd --uid 1000 --gid 1000 --create-home --home-dir "$HOME" --shell /bin/sh arduino; \
    install -d -m 0755 -o 1000 -g 1000 /work /work/toolchain /work/sketchbook /work/cache; \
    staging="$(mktemp -d)"; \
    archive="arduino-cli_$ARDUINO_CLI_VERSION"_Linux_64bit.tar.gz; \
    curl --fail --silent --show-error --location --retry 3 \
      "https://github.com/arduino/arduino-cli/releases/download/v$ARDUINO_CLI_VERSION/$archive" \
      --output "$staging/$archive"; \
    printf '%s  %s\n' "$ARDUINO_CLI_SHA256" "$staging/$archive" | sha256sum --check --strict; \
    tar -xzf "$staging/$archive" -C "$staging"; \
    install -D -m 0755 "$staging/arduino-cli" /usr/local/libexec/arduino-cli; \
    if [ -f "$staging/LICENSE.txt" ]; then \
      install -D -m 0644 "$staging/LICENSE.txt" /usr/local/share/doc/arduino-cli/LICENSE.txt; \
    fi; \
    rm -rf -- "$staging"

COPY --chmod=0755 arduino-cli /usr/local/bin/arduino-cli
COPY --chmod=0755 arduino-sandbox /usr/local/bin/arduino-sandbox
COPY --chmod=0755 smoke.sh /usr/local/bin/arduino-image-smoke
COPY arduino-cli.yaml libraries.txt /usr/local/share/arduino-avr/
COPY Blink/Blink.ino /usr/local/share/arduino-avr/Blink/Blink.ino

# Both headers are harmless fixtures. Their directory is owned by the image,
# and only the public control is readable by the compiler identity.
RUN set -eu; \
    install -d -m 0755 /etc/fanta-image-check; \
    printf '%s\n' '#define FANTA_IMAGE_POLICY_REVISION 1' > /etc/fanta-image-check/FantaPublicFixture.h; \
    printf '%s\n' '/* synthetic permission fixture */' > /etc/fanta-image-check/FantaPrivateFixture.h; \
    chmod 0444 /etc/fanta-image-check/FantaPublicFixture.h; \
    chmod 0400 /etc/fanta-image-check/FantaPrivateFixture.h; \
    install -d -m 0755 /usr/local/share/arduino-avr/offline-proof; \
    install -d -m 0755 /usr/local/share/arduino-avr/permission-proof; \
    printf '%s\n' '#define FANTA_PERMISSION_CHECK_REVISION 1' > /usr/local/share/arduino-avr/permission-proof/FantaPermissionFixture.h; \
    printf '%s\n' '#define FANTA_OFFLINE_CHECK_REVISION 1' > /usr/local/share/arduino-avr/offline-proof/FantaOfflineFixture.h; \
    chown root:root /etc; chmod 0755 /etc; \
    find /etc -xdev \( -type f -o -type d \) -uid 1000 -exec chown root '{}' +; \
    find /etc -xdev \( -type f -o -type d \) -perm /022 -exec chmod go-w '{}' +

USER 1000:1000
WORKDIR /work

RUN set -eu; \
    arduino-cli core update-index; \
    arduino-cli lib update-index; \
    arduino-cli core install "arduino:avr@$ARDUINO_AVR_VERSION"; \
    set -- /work/toolchain/packages/arduino/tools/avr-gcc/*/avr/include; \
    test "$#" -eq 1; test -d "$1"; \
    ln -s /etc/fanta-image-check/FantaPublicFixture.h "$1/FantaPublicFixture.h"; \
    ln -s /etc/fanta-image-check/FantaPrivateFixture.h "$1/FantaPrivateFixture.h"; \
    while IFS='|' read -r library version header; do \
      arduino-cli lib install --no-deps "$library@$version"; \
    done < /usr/local/share/arduino-avr/libraries.txt; \
    test -s /work/toolchain/package_index.json; \
    test -s /work/toolchain/library_index.json; \
    install -D /usr/local/share/arduino-avr/Blink/Blink.ino /work/src/Blink/Blink.ino; \
    for board in uno nano leonardo; do \
      arduino-cli compile --fqbn "arduino:avr:$board" --warnings default \
        --output-dir "/work/out/$board" /work/src/Blink; \
      test -s "/work/out/$board/Blink.ino.hex"; \
    done; \
    test "$(find /work/cache/cores -type f -name core.a -readable | wc -l)" -eq 3; \
    rm -rf -- /work/downloads /work/src /work/cache/sketches /work/out; \
    install -d -m 1777 /work/src; \
    install -d -m 0755 /work/out

# Exercise the privileged entry path against the same rootfs before release.
USER root
RUN /usr/local/bin/arduino-sandbox --check-permissions
USER 1000:1000
