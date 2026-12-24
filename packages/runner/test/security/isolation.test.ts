import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { judge, loadConfig, runProgram, withJob, compileProgram } from '../../src/index.ts';
import { execute, GVISOR, LIMITS, newJob, submission } from '../support/sandbox.ts';

const PRELUDE = `
  #include <arpa/inet.h>
  #include <cerrno>
  #include <cstdio>
  #include <cstring>
  #include <fcntl.h>
  #include <fstream>
  #include <iostream>
  #include <net/if.h>
  #include <sched.h>
  #include <string>
  #include <sys/mount.h>
  #include <sys/socket.h>
  #include <sys/stat.h>
  #include <sys/syscall.h>
  #include <sys/un.h>
  #include <unistd.h>
  void show(const std::string& name, long result) {
    std::cout << name << ": " << (result < 0 ? strerrorname_np(errno) : "ok") << std::endl;
  }
`;

describe('network', () => {
  it('has no route to any address and no interface except loopback', async () => {
    const { stdout } = await execute(`${PRELUDE}
      int main(){
        for (const char* ip : {"1.1.1.1", "172.17.0.1", "169.254.169.254", "192.168.1.1"})
          for (int type : {SOCK_STREAM, SOCK_DGRAM}) {
            int s = socket(AF_INET, type, 0);
            sockaddr_in a{}; a.sin_family=AF_INET; a.sin_port=htons(53); inet_pton(AF_INET, ip, &a.sin_addr);
            show(ip, connect(s,(sockaddr*)&a,sizeof a));
          }
        int s6 = socket(AF_INET6, SOCK_STREAM, 0);
        sockaddr_in6 b{}; b.sin6_family=AF_INET6; b.sin6_port=htons(53);
        inet_pton(AF_INET6, "2606:4700:4700::1111", &b.sin6_addr);
        show("ipv6", s6 < 0 ? -1 : connect(s6,(sockaddr*)&b,sizeof b));
        show("raw", socket(AF_INET, SOCK_RAW, IPPROTO_ICMP));
        struct if_nameindex* list = if_nameindex();
        for (auto* i = list; i && i->if_index; i++) std::cout << "interface " << i->if_name << "\\n";
      }`);
    const lines = stdout.trimEnd().split('\n');
    const attempts = lines.filter((line) => !line.startsWith('interface'));
    expect(attempts).toHaveLength(10);
    for (const line of attempts) {
      expect(line).toMatch(/: (ENETUNREACH|EPERM|EAFNOSUPPORT|EADDRNOTAVAIL)$/);
    }
    // Names only: tunnel templates such as tunl0 may exist but have no address or route.
    expect(lines).toContain('interface lo');
    expect(lines.some((line) => /interface (eth|veth|docker|wl|en)/.test(line))).toBe(false);
  });
});

describe('filesystem', () => {
  it('cannot be written outside /tmp', async () => {
    const { stdout } = await execute(`${PRELUDE}
      int main(){
        for (const char* p : {"/x","/etc/x","/usr/x","/sandbox/x","/sandbox/program","/sandbox/input",
                              "/sandbox/supervisor","/dev/x","/dev/shm/x","/proc/sys/kernel/hostname",
                              "/proc/sysrq-trigger","/sys/fs/cgroup/memory.max","/sys/fs/cgroup/cgroup.procs"})
          show(p, open(p, O_WRONLY|O_CREAT, 0600));
        show("/tmp/x", open("/tmp/x", O_WRONLY|O_CREAT, 0600));
      }`);
    const lines = stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(14);
    expect(lines.pop()).toBe('/tmp/x: ok');
    for (const line of lines) expect(line).toMatch(/: (EROFS|EACCES|ENOENT|EPERM|ETXTBSY)$/);
  });

  it('does not run files from /tmp', async () => {
    const { stdout } = await execute(`${PRELUDE}
      int main(){
        { std::ofstream("/tmp/p") << std::ifstream("/sandbox/program").rdbuf(); }
        show("chmod", chmod("/tmp/p", 0755));
        char* none[] = {nullptr};
        show("exec", execve("/tmp/p", none, none));
      }`);
    expect(stdout).toBe('chmod: ok\nexec: EACCES\n');
  });

  it('contains no expected output, Docker socket, shell or setuid file', async () => {
    const source = `${PRELUDE}
      #include <filesystem>
      #include <iterator>
      namespace fs = std::filesystem;
      int main(){
        // Built at run time so that the program does not find itself.
        std::string marker = "EXPECTED"; marker += "-MARKER"; marker += "-81723";
        auto contains = [&](const fs::path& p) {
          std::ifstream f(p, std::ios::binary);
          std::string s((std::istreambuf_iterator<char>(f)), {});
          return s.find(marker) != std::string::npos;
        };
        auto options = fs::directory_options::skip_permission_denied;
        std::error_code e;
        for (auto it = fs::recursive_directory_iterator("/", options, e); it != fs::recursive_directory_iterator(); it.increment(e)) {
          const auto& p = it->path();
          if (p == "/proc" || p == "/sys" || p == "/usr/include" || p == "/dev") { it.disable_recursion_pending(); continue; }
          std::error_code f;
          if (p.filename() == "docker.sock" || p.filename() == "sh" || p.filename() == "bash") std::cout << "found " << p << "\\n";
          auto status = it->symlink_status(f);
          if (fs::is_regular_file(status)) {
            if ((status.permissions() & (fs::perms::set_uid|fs::perms::set_gid)) != fs::perms::none) std::cout << "setuid " << p << "\\n";
            if (it->file_size(f) < (1<<20) && contains(p)) std::cout << "marker in " << p << "\\n";
          }
        }
        for (const char* p : {"/proc/self/environ","/proc/self/mountinfo","/proc/self/cmdline","/proc/1/cmdline"})
          if (contains(p)) std::cout << "marker in " << p << "\\n";
        std::cout << marker << "\\n";
      }`;
    const request = submission(source, [['input', 'EXPECTED-MARKER-81723\n']], {
      timeLimitMs: 5000,
      memoryLimitMb: 256,
    });
    expect((await judge(request, loadConfig())).verdict).toBe('AC');
  });
});

describe('privileges', () => {
  it('are absent and cannot be gained', async () => {
    const { stdout } = await execute(`${PRELUDE}
      int main(){
        std::cout << getuid() << " " << geteuid() << " " << getgid() << "\\n";
        std::ifstream status("/proc/self/status");
        for (std::string l; getline(status,l);)
          for (const char* k : {"Groups:","CapInh","CapPrm","CapEff","CapBnd","CapAmb","NoNewPrivs","Seccomp:"})
            if (l.starts_with(k)) std::cout << l << "\\n";
        show("setuid", setuid(0));
        show("user namespace", unshare(CLONE_NEWUSER));
        show("mount", mount("none","/tmp","tmpfs",0,nullptr));
        show("bpf", syscall(SYS_bpf, 0, nullptr, 0));
        show("io_uring", syscall(SYS_io_uring_setup, 1, nullptr));
        show("mknod", mknod("/tmp/disk", S_IFBLK|0600, 0x0801));
        extern char** environ;
        for (char** v = environ; *v; v++) std::cout << *v << "\\n";
      }`);
    expect(stdout.trimEnd().split('\n').map((line) => line.replace(/\s+/g, ' ').trim())).toEqual([
      '10001 10001 10001',
      expect.stringMatching(/^Groups:( 10001)?$/),
      'CapInh: 0000000000000000',
      'CapPrm: 0000000000000000',
      'CapEff: 0000000000000000',
      'CapBnd: 0000000000000000',
      'CapAmb: 0000000000000000',
      'NoNewPrivs: 1',
      'Seccomp: 2',
      'setuid: EPERM',
      'user namespace: EPERM',
      'mount: EPERM',
      'bpf: EPERM',
      'io_uring: EPERM',
      'mknod: EPERM',
      'PATH=/usr/bin',
      'HOME=/tmp',
      'TMPDIR=/tmp',
      'LC_ALL=C',
    ]);
  });
});

describe('container settings', () => {
  it('are the ones Docker actually applied', async () => {
    const request = newJob();
    await withJob(request, loadConfig(), undefined, async (job) => {
      await compileProgram(job, Buffer.from('#include <unistd.h>\nint main(){sleep(2);}'));
      const running = runProgram(job, Buffer.from(''), LIMITS);
      const docker = (...args: string[]) => execFileSync('docker', args).toString();
      let id = '';
      await expect
        .poll(() => {
          id = docker('ps', '-q', `--filter=label=codearbiter.judge-run=${request.judgeRunId}`).trim();
          return id;
        })
        .not.toBe('');
      const [info] = JSON.parse(docker('inspect', id)) as [
        {
          AppArmorProfile: string;
          Config: { User: string; Env: string[] | null };
          HostConfig: Record<string, unknown> & { SecurityOpt: string[] };
          Mounts: { RW: boolean }[];
        },
      ];
      await running;

      expect(info.HostConfig).toMatchObject({
        NetworkMode: 'none',
        ReadonlyRootfs: true,
        Privileged: false,
        CapAdd: null,
        CapDrop: ['ALL'],
        Runtime: GVISOR ? 'runsc' : 'runc',
        // Under gVisor these are the backstop around the sandbox's own limits. Equal
        // memory values mean no swap.
        Memory: (GVISOR ? 192 : 128) * 1024 * 1024,
        MemorySwap: (GVISOR ? 192 : 128) * 1024 * 1024,
        PidsLimit: GVISOR ? 512 : 64,
        NanoCpus: 1_000_000_000,
        IpcMode: 'none',
        LogConfig: { Type: 'none' },
      });
      expect(info.HostConfig['Init'] ?? false).toBe(false);
      expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges');
      expect(info.HostConfig.SecurityOpt.some((option) => option.startsWith('seccomp={'))).toBe(true);
      expect(info.AppArmorProfile).toBe('docker-default');
      expect(info.Config.User).toBe('10001:10001');
      expect(info.Config.Env ?? []).toEqual([expect.stringMatching(/^PATH=/)]);
      expect(info.Mounts).toHaveLength(2);
      expect(info.Mounts.every((mount) => !mount.RW)).toBe(true);
    });
  });
});
