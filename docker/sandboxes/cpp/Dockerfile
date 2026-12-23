# C++20 sandbox image. Build context: docker/ (see `pnpm sandbox:build`).
# The final stage holds only the compiler, its libraries and the supervisor:
# no shell, package manager or setuid files.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS toolchain
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc g++ libc6-dev \
 && rm -rf /var/lib/apt/lists/*

FROM toolchain AS rootfs
COPY sandbox-config/supervisor.c /build/supervisor.c
RUN set -eu; \
    root=/rootfs; triplet=x86_64-linux-gnu; \
    mkdir -p $root/usr/bin $root/usr/lib $root/usr/lib64 $root/etc $root/sandbox; \
    mkdir -m 1777 $root/tmp; \
    ln -s usr/bin $root/bin; ln -s usr/lib $root/lib; ln -s usr/lib64 $root/lib64; \
    cp -L /usr/bin/g++ /usr/bin/as /usr/bin/ld $root/usr/bin/; \
    cp -a /usr/lib64/. $root/usr/lib64/; \
    cp -a /usr/include $root/usr/include; \
    cp -a /usr/lib/gcc /usr/lib/linux /usr/lib/$triplet $root/usr/lib/; \
    find $root/usr/lib/linux/uapi -mindepth 1 -maxdepth 1 ! -name x86 -exec rm -rf {} +; \
    mkdir -p $root/usr/libexec; cp -a /usr/libexec/gcc $root/usr/libexec/; \
    find $root/usr \( -name cc1 -o -name lto1 -o -name lto-wrapper -o -name 'lib*san.*' \
        -o -name 'lib*san_*' -o -name 'libgprofng*' \) -delete; \
    rm -rf $root/usr/lib/$triplet/gconv $root/usr/lib/$triplet/perl* \
        $root/usr/lib/$triplet/security $root/usr/lib/$triplet/systemd; \
    find $root -xdev -type f -perm /6000 -exec chmod a-s {} +; \
    echo 'sandbox:x:10001:10001::/tmp:/nonexistent' > $root/etc/passwd; \
    echo 'sandbox:x:10001:' > $root/etc/group; \
    gcc -std=c17 -O2 -static -Wall -Wextra -Werror -o $root/sandbox/supervisor /build/supervisor.c; \
    chmod 0555 $root/sandbox/supervisor $root/sandbox

FROM scratch
COPY --from=rootfs /rootfs/ /
USER 10001:10001
WORKDIR /sandbox
ENTRYPOINT ["/sandbox/supervisor"]
