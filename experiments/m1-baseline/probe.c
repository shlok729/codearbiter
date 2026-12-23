// Static probe for the M1 baseline experiment. It runs as PID 1 in a container
// and prints cgroup v2 values. It is not part of the judge.
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>

static long long read_value(const char *path, const char *key) {
  FILE *f = fopen(path, "re");
  if (!f) return -1;
  char name[64];
  long long value = -1;
  if (!key) {
    if (fscanf(f, "%lld", &value) != 1) value = -1;
  } else {
    long long v;
    while (fscanf(f, "%63s %lld", name, &v) == 2)
      if (strcmp(name, key) == 0) value = v;
  }
  fclose(f);
  return value;
}

static long long now_us(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000000LL + t.tv_nsec / 1000;
}

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "baseline";
  long long peak0 = read_value("/sys/fs/cgroup/memory.peak", NULL);
  long long cur0 = read_value("/sys/fs/cgroup/memory.current", NULL);

  if (strcmp(mode, "alloc") == 0) {
    size_t bytes = (size_t)atoi(argv[2]) << 20;
    char *p = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return 1;
    for (size_t i = 0; i < bytes; i += 4096) p[i] = 1;
  }

  long long cpu0 = read_value("/sys/fs/cgroup/cpu.stat", "usage_usec");
  long long wall0 = now_us();
  if (strcmp(mode, "spin") == 0) {
    volatile uint64_t sink;
    uint64_t x = 88172645463325252ULL;
    for (long long i = 0, n = atoll(argv[2]); i < n; i++) {
      x ^= x << 13; x ^= x >> 7; x ^= x << 17;
    }
    sink = x; (void)sink;
  }
  long long wall = now_us() - wall0;
  long long cpu = read_value("/sys/fs/cgroup/cpu.stat", "usage_usec") - cpu0;

  printf("%lld %lld %lld %lld %lld\n", peak0, cur0,
         read_value("/sys/fs/cgroup/memory.peak", NULL), cpu, wall);
  return 0;
}
