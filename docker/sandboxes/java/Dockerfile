# Java 25 sandbox image. Build context: docker/ (see `pnpm sandbox:build`).
# The final stage holds a trimmed Java runtime with javac, the libraries it
# needs and the supervisor: no shell, package manager or setuid files.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS toolchain
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev binutils openjdk-25-jdk-headless \
 && rm -rf /var/lib/apt/lists/*

FROM toolchain AS rootfs
COPY sandbox-config/supervisor.c sandboxes/java/Compile.java /build/
RUN set -eu; \
    root=/rootfs; triplet=x86_64-linux-gnu; \
    mkdir -p $root/usr/bin $root/usr/lib/$triplet $root/usr/lib64 $root/etc $root/sandbox; \
    mkdir -m 1777 $root/tmp; \
    ln -s usr/bin $root/bin; ln -s usr/lib $root/lib; ln -s usr/lib64 $root/lib64; \
    jlink --add-modules java.base,jdk.compiler --strip-debug --no-header-files --no-man-pages \
        --generate-cds-archive --output $root/usr/lib/java; \
    javac -d /build/classes /build/Compile.java; \
    jar --create --file $root/sandbox/compiler.jar -C /build/classes .; \
    cp -L /usr/lib64/ld-linux-x86-64.so.2 $root/usr/lib64/; \
    find $root/usr/lib/java -type f \( -name '*.so' -o -path '*/bin/java' \) -exec ldd {} + \
        | awk '$2 == "=>" && $3 ~ /^\// && $3 !~ /rootfs/ {print $3}' | sort -u \
        | xargs -I{} cp -L {} $root/usr/lib/$triplet/; \
    find $root/usr/lib/java/bin -type f ! -name java -delete; \
    find $root -xdev -type f -perm /6000 -exec chmod a-s {} +; \
    echo 'sandbox:x:10001:10001::/tmp:/nonexistent' > $root/etc/passwd; \
    echo 'sandbox:x:10001:' > $root/etc/group; \
    gcc -std=c17 -O2 -static -Wall -Wextra -Werror -o $root/sandbox/supervisor /build/supervisor.c; \
    chmod 0555 $root/sandbox/supervisor $root/sandbox; chmod 0444 $root/sandbox/compiler.jar

FROM scratch
COPY --from=rootfs /rootfs/ /
USER 10001:10001
WORKDIR /sandbox
ENTRYPOINT ["/sandbox/supervisor"]
