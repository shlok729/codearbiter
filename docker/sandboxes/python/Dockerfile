# CPython 3.13 sandbox image. Build context: docker/ (see `pnpm sandbox:build`).
# The final stage holds the interpreter, its standard library and the
# supervisor: no shell, package manager, pip or setuid files.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS toolchain
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev python3.13 \
 && rm -rf /var/lib/apt/lists/*

FROM toolchain AS rootfs
COPY sandbox-config/supervisor.c sandboxes/python/compile.py /build/
RUN set -eu; \
    root=/rootfs; triplet=x86_64-linux-gnu; lib=$root/usr/lib/python3.13; \
    mkdir -p $root/usr/bin $root/usr/lib/$triplet $root/usr/lib64 $root/etc $root/sandbox; \
    mkdir -m 1777 $root/tmp; \
    ln -s usr/bin $root/bin; ln -s usr/lib $root/lib; ln -s usr/lib64 $root/lib64; \
    cp -L /usr/bin/python3.13 $root/usr/bin/python3; \
    cp -a /usr/lib/python3.13 $root/usr/lib/; \
    rm -rf $lib/ensurepip $lib/idlelib $lib/tkinter $lib/turtledemo $lib/turtle.py $lib/pydoc_data \
        $lib/test $lib/venv $lib/config-3.13-* $lib/sitecustomize.py $lib/EXTERNALLY-MANAGED; \
    # Extensions for databases, terminals and TLS, whose libraries are left out.
    rm -f $lib/lib-dynload/_ssl.* $lib/lib-dynload/_hashlib.* $lib/lib-dynload/_sqlite3.* \
        $lib/lib-dynload/_curses* $lib/lib-dynload/readline.* $lib/lib-dynload/_dbm.* \
        $lib/lib-dynload/_gdbm.* $lib/lib-dynload/_tkinter.* $lib/lib-dynload/_test* $lib/lib-dynload/_xxtest*; \
    cp -L /usr/lib64/ld-linux-x86-64.so.2 $root/usr/lib64/; \
    { ldd $root/usr/bin/python3; for f in $lib/lib-dynload/*.so; do ldd $f; done; } \
        | awk '$2 == "=>" && $3 ~ /^\// {print $3}' | sort -u | xargs -I{} cp -L {} $root/usr/lib/$triplet/; \
    # The file system is read-only at run time, so the library is compiled here.
    find $lib -name __pycache__ -prune -exec rm -rf {} +; \
    python3.13 -m compileall -q -s $root --invalidation-mode unchecked-hash $lib; \
    install -m 0444 /build/compile.py $root/sandbox/compile.py; \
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
