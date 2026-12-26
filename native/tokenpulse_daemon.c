/*
 * TokenPulse Ultra-Light Daemon (libc ONLY + posix_spawn — ZERO fork(), ZERO libsqlite3)
 * Avoids macOS libSystem malloc/objc atfork initialization so resident footprint stays in ~kB!
 */
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif

#define MAX_WORKERS 32
#define DEFAULT_SCAN_INTERVAL_MS (300LL * 1000LL)

extern char **environ;
static volatile sig_atomic_t g_running = 1;
static pid_t g_workers[MAX_WORKERS];
static pid_t g_scan_pid = -1;

static void on_sig(int s) {
    (void)s;
    g_running = 0;
}

static int64_t now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
    }
    struct timeval tv;
    gettimeofday(&tv, NULL);
    return (int64_t)tv.tv_sec * 1000LL + (int64_t)(tv.tv_usec / 1000);
}

static void safe_strcpy(char *dst, size_t cap, const char *src) {
    if (!dst || cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t len = strlen(src);
    if (len >= cap) len = cap - 1;
    if (len > 0) memcpy(dst, src, len);
    dst[len] = '\0';
}

static void resolve_paths(char *worker_bin, size_t worker_cap, char *fallback_scan_file, size_t scan_cap) {
    safe_strcpy(worker_bin, worker_cap, "./bin/tokenpulse-worker");
    if (fallback_scan_file && scan_cap > 0) fallback_scan_file[0] = '\0';

#ifdef __APPLE__
    char exe_buf[PATH_MAX];
    uint32_t sz = (uint32_t)sizeof(exe_buf);
    if (_NSGetExecutablePath(exe_buf, &sz) == 0) {
        char resolved[PATH_MAX];
        const char *exe_path = realpath(exe_buf, resolved) ? resolved : exe_buf;
        char dir_copy[PATH_MAX];
        safe_strcpy(dir_copy, sizeof(dir_copy), exe_path);
        const char *dir = dirname(dir_copy);
        if (dir && dir[0]) {
            char cand[PATH_MAX];
            int n = snprintf(cand, sizeof(cand), "%s/tokenpulse-worker", dir);
            if (n > 0 && (size_t)n < sizeof(cand)) {
                struct stat st;
                if (stat(cand, &st) == 0 && S_ISREG(st.st_mode)) {
                    safe_strcpy(worker_bin, worker_cap, cand);
                }
            }
            if (fallback_scan_file && scan_cap > 0) {
                char parent_copy[PATH_MAX];
                safe_strcpy(parent_copy, sizeof(parent_copy), dir);
                const char *parent = dirname(parent_copy);
                if (parent && parent[0]) {
                    int m = snprintf(fallback_scan_file, scan_cap, "%s/data/.scan_interval", parent);
                    if (m < 0 || (size_t)m >= scan_cap) fallback_scan_file[0] = '\0';
                }
            }
        }
    }
#else
    char exe_buf[PATH_MAX];
    ssize_t rl = readlink("/proc/self/exe", exe_buf, sizeof(exe_buf) - 1);
    if (rl > 0) {
        exe_buf[rl] = '\0';
        char dir_copy[PATH_MAX];
        safe_strcpy(dir_copy, sizeof(dir_copy), exe_buf);
        const char *dir = dirname(dir_copy);
        if (dir && dir[0]) {
            char cand[PATH_MAX];
            int n = snprintf(cand, sizeof(cand), "%s/tokenpulse-worker", dir);
            if (n > 0 && (size_t)n < sizeof(cand)) {
                struct stat st;
                if (stat(cand, &st) == 0 && S_ISREG(st.st_mode)) {
                    safe_strcpy(worker_bin, worker_cap, cand);
                }
            }
            if (fallback_scan_file && scan_cap > 0) {
                char parent_copy[PATH_MAX];
                safe_strcpy(parent_copy, sizeof(parent_copy), dir);
                const char *parent = dirname(parent_copy);
                if (parent && parent[0]) {
                    int m = snprintf(fallback_scan_file, scan_cap, "%s/data/.scan_interval", parent);
                    if (m < 0 || (size_t)m >= scan_cap) fallback_scan_file[0] = '\0';
                }
            }
        }
    }
#endif
}

static void reap_children(void) {
    pid_t pid;
    while ((pid = waitpid(-1, NULL, WNOHANG)) > 0) {
        if (pid == g_scan_pid) {
            g_scan_pid = -1;
            continue;
        }
        for (int i = 0; i < MAX_WORKERS; i++) {
            if (g_workers[i] == pid) {
                g_workers[i] = -1;
                break;
            }
        }
    }
}

static int find_free_worker_slot(void) {
    for (int i = 0; i < MAX_WORKERS; i++) {
        if (g_workers[i] <= 0) return i;
    }
    return -1;
}

static bool has_active_children(void) {
    if (g_scan_pid > 0) return true;
    for (int i = 0; i < MAX_WORKERS; i++) {
        if (g_workers[i] > 0) return true;
    }
    return false;
}

static void write_503_and_close(int fd) {
    static const char resp[] =
        "HTTP/1.1 503 Service Unavailable\r\n"
        "Content-Length: 0\r\n"
        "Connection: close\r\n\r\n";
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0) fcntl(fd, F_SETFL, fl | O_NONBLOCK);
    struct timeval snd_tv = { .tv_sec = 0, .tv_usec = 500000 };
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &snd_tv, sizeof(snd_tv));
    size_t len = sizeof(resp) - 1;
    size_t off = 0;
    while (off < len) {
        ssize_t w = write(fd, resp + off, len - off);
        if (w <= 0) {
            if (w < 0 && errno == EINTR) continue;
            break;
        }
        off += (size_t)w;
    }
    close(fd);
}

static pid_t spawn_worker(const char *worker_bin, const char *mode, int client_fd, const char *port_str, const char *host_str) {
    posix_spawn_file_actions_t fa;
    if (posix_spawn_file_actions_init(&fa) != 0) {
        if (client_fd >= 0) close(client_fd);
        return -1;
    }

    if (client_fd >= 0) {
        if (posix_spawn_file_actions_adddup2(&fa, client_fd, 10) != 0) {
            posix_spawn_file_actions_destroy(&fa);
            close(client_fd);
            return -1;
        }
        if (client_fd != 10) {
            if (posix_spawn_file_actions_addclose(&fa, client_fd) != 0) {
                posix_spawn_file_actions_destroy(&fa);
                close(client_fd);
                return -1;
            }
        }
    }

    char *argv[] = { (char *)worker_bin, (char *)mode, (char *)port_str, (char *)host_str, NULL };
    pid_t pid = -1;
    int rc = posix_spawn(&pid, worker_bin, &fa, NULL, argv, environ);

    posix_spawn_file_actions_destroy(&fa);
    if (client_fd >= 0) close(client_fd);
    return (rc == 0) ? pid : -1;
}

typedef struct {
    bool has_file;
    time_t mtime;
    ino_t ino;
    off_t size;
    char path[PATH_MAX];
} ScanIntervalState;

static void check_scan_interval(ScanIntervalState *st_state, const char *fallback_path, int64_t *scan_interval_ms) {
    const char *path = "./data/.scan_interval";
    struct stat sb;
    if (stat(path, &sb) != 0 || !S_ISREG(sb.st_mode)) {
        if (fallback_path && fallback_path[0] && stat(fallback_path, &sb) == 0 && S_ISREG(sb.st_mode)) {
            path = fallback_path;
        } else {
            st_state->has_file = false;
            return;
        }
    }

    if (st_state->has_file &&
        st_state->mtime == sb.st_mtime &&
        st_state->ino == sb.st_ino &&
        st_state->size == sb.st_size &&
        strcmp(st_state->path, path) == 0) {
        return;
    }

    st_state->has_file = true;
    st_state->mtime = sb.st_mtime;
    st_state->ino = sb.st_ino;
    st_state->size = sb.st_size;
    safe_strcpy(st_state->path, sizeof(st_state->path), path);

    int fd = open(path, O_RDONLY);
    if (fd < 0) return;
    char buf[64];
    ssize_t n = read(fd, buf, sizeof(buf) - 1);
    close(fd);
    if (n <= 0) return;
    buf[n] = '\0';

    char *end = NULL;
    errno = 0;
    long sec = strtol(buf, &end, 10);
    if (errno != 0 || end == buf) return;
    if (sec <= 0) {
        *scan_interval_ms = 0;
    } else {
        if (sec < 30) sec = 30;
        if (sec > 86400L * 365L) sec = 86400L * 365L;
        *scan_interval_ms = (int64_t)sec * 1000LL;
    }
}

int main(int argc, char **argv) {
    signal(SIGINT, on_sig);
    signal(SIGTERM, on_sig);
    signal(SIGPIPE, SIG_IGN);

    for (int i = 0; i < MAX_WORKERS; i++) g_workers[i] = -1;

    const char *env_port = getenv("PORT");
    int port = 4848;
    char port_buf[16];
    safe_strcpy(port_buf, sizeof(port_buf), "4848");
    if (env_port && env_port[0]) {
        char *endp = NULL;
        errno = 0;
        long p = strtol(env_port, &endp, 10);
        if (errno == 0 && endp != env_port && *endp == '\0' && p >= 1 && p <= 65535) {
            port = (int)p;
            snprintf(port_buf, sizeof(port_buf), "%d", port);
        }
    }
    const char *port_str = port_buf;

    const char *host_str = getenv("HOST");
    if (!host_str || !host_str[0]) host_str = "127.0.0.1";
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--local-only") == 0) host_str = "127.0.0.1";
        else if (strcmp(argv[i], "--lan") == 0) host_str = "0.0.0.0";
    }

    char worker_bin[PATH_MAX];
    char fallback_scan_file[PATH_MAX];
    resolve_paths(worker_bin, sizeof(worker_bin), fallback_scan_file, sizeof(fallback_scan_file));

    const char *env_db = getenv("AI_USAGE_DB");
    const char *db_path = (env_db && env_db[0]) ? env_db : "./data/usage.sqlite";
    struct stat db_st;
    bool db_exists = (stat(db_path, &db_st) == 0 && S_ISREG(db_st.st_mode));

    if (!db_exists) {
        /* First boot: initialize schema & initial scan synchronously before serving */
        pid_t init_pid = spawn_worker(worker_bin, "--init", -1, port_str, host_str);
        if (init_pid > 0) {
            while (waitpid(init_pid, NULL, 0) < 0 && errno == EINTR) {}
        }
    }

    int srv = socket(AF_INET, SOCK_STREAM, 0);
    if (srv < 0) return 1;
    fcntl(srv, F_SETFD, FD_CLOEXEC);
    int one = 1;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    if (inet_pton(AF_INET, host_str, &addr.sin_addr) <= 0) addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

    if (bind(srv, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        close(srv);
        return 1;
    }
    if (listen(srv, 64) < 0) {
        close(srv);
        return 1;
    }

    if (db_exists) {
        /* DB already exists: start accepting immediately and run --init asynchronously */
        pid_t init_pid = spawn_worker(worker_bin, "--init", -1, port_str, host_str);
        if (init_pid > 0) g_scan_pid = init_pid;
    }

    int64_t last_scan = now_ms();
    int64_t scan_interval_ms = DEFAULT_SCAN_INTERVAL_MS;
    ScanIntervalState scan_state;
    memset(&scan_state, 0, sizeof(scan_state));
    check_scan_interval(&scan_state, fallback_scan_file, &scan_interval_ms);

    struct pollfd pfd;
    pfd.fd = srv;
    pfd.events = POLLIN;

    while (g_running) {
        reap_children();
        check_scan_interval(&scan_state, fallback_scan_file, &scan_interval_ms);

        int rc = poll(&pfd, 1, 5000);
        if (rc > 0 && (pfd.revents & POLLIN)) {
            int cfd = accept(srv, NULL, NULL);
            if (cfd >= 0) {
                reap_children();
                int slot = find_free_worker_slot();
                if (slot < 0) {
                    write_503_and_close(cfd);
                } else {
                    pid_t pid = spawn_worker(worker_bin, "--serve", cfd, port_str, host_str);
                    if (pid > 0) g_workers[slot] = pid;
                }
            }
        }

        reap_children();
        check_scan_interval(&scan_state, fallback_scan_file, &scan_interval_ms);
        int64_t t = now_ms();
        if (scan_interval_ms > 0 && g_scan_pid <= 0 && (t - last_scan >= scan_interval_ms)) {
            last_scan = t;
            pid_t spid = spawn_worker(worker_bin, "--scan", -1, port_str, host_str);
            if (spid > 0) g_scan_pid = spid;
        }
    }

    close(srv);

    int64_t deadline = now_ms() + 2000LL;
    for (;;) {
        reap_children();
        if (!has_active_children() || now_ms() >= deadline) break;
        struct timespec ts;
        ts.tv_sec = 0;
        ts.tv_nsec = 50L * 1000L * 1000L;
        nanosleep(&ts, NULL);
    }
    return 0;
}
