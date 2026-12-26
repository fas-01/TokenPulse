/*
 * TokenPulse Ultra-Low-Memory Ephemeral HTTP Worker (Pure C + libsqlite3)
 * Handles a single HTTP request on FD 10 (or one-shot --init / --scan) and exits immediately,
 * returning 100% of query/buffer RAM back to macOS.
 */

#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <limits.h>
#include <math.h>
#include <net/if.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sqlite3.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

#define MAX_REQ_SIZE 32768
#define MAX_BODY_SIZE (MAX_REQ_SIZE - 1024)
#define MAX_PATH_LEN 1024
#define MAX_CUSTOM_PATHS 16
#define CUSTOM_PATH_LEN 512

static char g_db_path[MAX_PATH_LEN];
static char g_public_dir[MAX_PATH_LEN];
static char g_project_dir[MAX_PATH_LEN];
static char g_node_bin[MAX_PATH_LEN];
static char g_auth_token[256] = "";
static char g_ts_dns[256] = "";
static int g_port = 4848;
static char g_host[64] = "127.0.0.1";

static int64_t now_ms(void) {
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

static bool consttime_eq(const char *a, const char *b) {
    if (!a || !b) return false;
    size_t la = strlen(a);
    size_t lb = strlen(b);
    size_t maxl = la > lb ? la : lb;
    unsigned char diff = (unsigned char)(la != lb);
    for (size_t i = 0; i < maxl; i++) {
        unsigned char ca = (i < la) ? (unsigned char)a[i] : 0;
        unsigned char cb = (i < lb) ? (unsigned char)b[i] : 0;
        diff |= (unsigned char)(ca ^ cb);
    }
    return diff == 0;
}

static bool is_valid_oauth_provider(const char *p) {
    static const char *const allowed[] = {
        "codex",
        "antigravity",
        "claude-code",
        "github-copilot",
        "gemini-cli",
        "deepseek-harness",
        "kimi-code",
        "grok",
        NULL
    };
    if (!p || !p[0]) return false;
    for (int i = 0; allowed[i]; i++) {
        if (strcmp(p, allowed[i]) == 0) return true;
    }
    return false;
}

/* ---------- Dynamic String Buffer ---------- */
typedef struct {
    char *data;
    size_t len;
    size_t cap;
    bool failed;
} StrBuf;

static void sb_init(StrBuf *sb, size_t init_cap) {
    sb->cap = init_cap < 256 ? 256 : init_cap;
    sb->data = (char *)malloc(sb->cap);
    sb->len = 0;
    sb->failed = (sb->data == NULL);
    if (sb->data) sb->data[0] = '\0';
}

static void sb_free(StrBuf *sb) {
    free(sb->data);
    sb->data = NULL;
    sb->len = sb->cap = 0;
    sb->failed = false;
}

static bool sb_reserve(StrBuf *sb, size_t extra) {
    if (sb->failed || !sb->data) return false;
    if (sb->len >= SIZE_MAX - 1 || extra > SIZE_MAX - sb->len - 1) {
        sb->failed = true;
        return false;
    }
    size_t needed = sb->len + extra + 1;
    if (needed <= sb->cap) return true;
    size_t ncap = sb->cap;
    while (ncap < needed) {
        if (ncap > SIZE_MAX / 2) {
            ncap = needed;
            break;
        }
        ncap *= 2;
    }
    char *nd = (char *)realloc(sb->data, ncap);
    if (!nd) {
        sb->failed = true;
        return false;
    }
    sb->data = nd;
    sb->cap = ncap;
    return true;
}

static void sb_append_n(StrBuf *sb, const char *s, size_t n) {
    if (!s || !n || sb->failed) return;
    if (!sb_reserve(sb, n)) return;
    memcpy(sb->data + sb->len, s, n);
    sb->len += n;
    sb->data[sb->len] = '\0';
}

static void sb_append(StrBuf *sb, const char *s) {
    if (s) sb_append_n(sb, s, strlen(s));
}

static void sb_printf(StrBuf *sb, const char *fmt, ...) {
    if (sb->failed) return;
    va_list ap, ap2;
    va_start(ap, fmt);
    va_copy(ap2, ap);
    int need = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (need < 0) {
        sb->failed = true;
        va_end(ap2);
        return;
    }
    if (need > 0) {
        if (!sb_reserve(sb, (size_t)need)) {
            va_end(ap2);
            return;
        }
        int wrote = vsnprintf(sb->data + sb->len, (size_t)need + 1, fmt, ap2);
        if (wrote < 0) {
            sb->failed = true;
            va_end(ap2);
            return;
        }
        sb->len += (size_t)need;
    }
    va_end(ap2);
}

static void sb_json_str(StrBuf *sb, const char *s) {
    if (!s) {
        sb_append(sb, "null");
        return;
    }
    sb_append_n(sb, "\"", 1);
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        switch (*p) {
            case '"':  sb_append(sb, "\\\""); break;
            case '\\': sb_append(sb, "\\\\"); break;
            case '\b': sb_append(sb, "\\b"); break;
            case '\f': sb_append(sb, "\\f"); break;
            case '\n': sb_append(sb, "\\n"); break;
            case '\r': sb_append(sb, "\\r"); break;
            case '\t': sb_append(sb, "\\t"); break;
            default:
                if (*p < 0x20) sb_printf(sb, "\\u%04x", *p);
                else sb_append_n(sb, (const char *)p, 1);
        }
    }
    sb_append_n(sb, "\"", 1);
}

/* ---------- Lightweight JSON Scanner ---------- */
static const char *json_skip_ws(const char *p) {
    if (!p) return NULL;
    while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r') p++;
    return p;
}

static bool parse_hex4(const char *p, unsigned *out) {
    unsigned v = 0;
    for (int i = 0; i < 4; i++) {
        unsigned char c = (unsigned char)p[i];
        unsigned d;
        if (c >= '0' && c <= '9') d = (unsigned)(c - '0');
        else if (c >= 'a' && c <= 'f') d = (unsigned)(c - 'a' + 10);
        else if (c >= 'A' && c <= 'F') d = (unsigned)(c - 'A' + 10);
        else return false;
        v = (v << 4) | d;
    }
    *out = v;
    return true;
}

static void json_emit_utf8(unsigned cp, char *out, size_t cap, size_t *idx) {
    if (!out || cap == 0 || cp == 0) return;
    if (cp <= 0x7F) {
        if (*idx + 1 < cap) out[(*idx)++] = (char)cp;
    } else if (cp <= 0x7FF) {
        if (*idx + 2 < cap) {
            out[(*idx)++] = (char)(0xC0 | (cp >> 6));
            out[(*idx)++] = (char)(0x80 | (cp & 0x3F));
        }
    } else if (cp <= 0xFFFF) {
        if (*idx + 3 < cap) {
            out[(*idx)++] = (char)(0xE0 | (cp >> 12));
            out[(*idx)++] = (char)(0x80 | ((cp >> 6) & 0x3F));
            out[(*idx)++] = (char)(0x80 | (cp & 0x3F));
        }
    } else if (cp <= 0x10FFFF) {
        if (*idx + 4 < cap) {
            out[(*idx)++] = (char)(0xF0 | (cp >> 18));
            out[(*idx)++] = (char)(0x80 | ((cp >> 12) & 0x3F));
            out[(*idx)++] = (char)(0x80 | ((cp >> 6) & 0x3F));
            out[(*idx)++] = (char)(0x80 | (cp & 0x3F));
        }
    }
}

static const char *json_parse_string_raw(const char *p, char *out, size_t cap, bool *truncated) {
    if (truncated) *truncated = false;
    if (!p || *p != '"') return NULL;
    p++;
    size_t j = 0;
    while (*p) {
        unsigned char c = (unsigned char)*p;
        if (c == '"') {
            if (out && cap > 0) out[j] = '\0';
            return p + 1;
        }
        if (c < 0x20) return NULL;
        if (c == '\\') {
            p++;
            if (!*p) return NULL;
            switch (*p) {
                case '"':  c = '"';  p++; break;
                case '\\': c = '\\'; p++; break;
                case '/':  c = '/';  p++; break;
                case 'b':  c = '\b'; p++; break;
                case 'f':  c = '\f'; p++; break;
                case 'n':  c = '\n'; p++; break;
                case 'r':  c = '\r'; p++; break;
                case 't':  c = '\t'; p++; break;
                case 'u': {
                    unsigned cp = 0;
                    if (!parse_hex4(p + 1, &cp)) return NULL;
                    p += 5;
                    if (cp >= 0xD800 && cp <= 0xDBFF && p[0] == '\\' && p[1] == 'u') {
                        unsigned low = 0;
                        if (parse_hex4(p + 2, &low) && low >= 0xDC00 && low <= 0xDFFF) {
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                            p += 6;
                        }
                    }
                    if (out && cap > 0) {
                        size_t before = j;
                        json_emit_utf8(cp, out, cap, &j);
                        if (cp != 0 && j == before && truncated) *truncated = true;
                    }
                    continue;
                }
                default:
                    return NULL;
            }
            if (out && cap > 0) {
                if (j + 1 < cap) out[j++] = (char)c;
                else if (truncated) *truncated = true;
            }
        } else {
            p++;
            if (out && cap > 0) {
                if (j + 1 < cap) out[j++] = (char)c;
                else if (truncated) *truncated = true;
            }
        }
    }
    return NULL;
}

static const char *json_skip_value_depth(const char *p, int depth) {
    if (!p || depth > 64) return NULL;
    p = json_skip_ws(p);
    if (!*p) return NULL;

    if (*p == '"') {
        return json_parse_string_raw(p, NULL, 0, NULL);
    }
    if (*p == '{') {
        p = json_skip_ws(p + 1);
        if (*p == '}') return p + 1;
        for (;;) {
            if (*p != '"') return NULL;
            p = json_parse_string_raw(p, NULL, 0, NULL);
            if (!p) return NULL;
            p = json_skip_ws(p);
            if (*p != ':') return NULL;
            p = json_skip_value_depth(p + 1, depth + 1);
            if (!p) return NULL;
            p = json_skip_ws(p);
            if (*p == ',') {
                p = json_skip_ws(p + 1);
                continue;
            }
            if (*p == '}') return p + 1;
            return NULL;
        }
    }
    if (*p == '[') {
        p = json_skip_ws(p + 1);
        if (*p == ']') return p + 1;
        for (;;) {
            p = json_skip_value_depth(p, depth + 1);
            if (!p) return NULL;
            p = json_skip_ws(p);
            if (*p == ',') {
                p = json_skip_ws(p + 1);
                continue;
            }
            if (*p == ']') return p + 1;
            return NULL;
        }
    }
    if (strncmp(p, "true", 4) == 0) return p + 4;
    if (strncmp(p, "false", 5) == 0) return p + 5;
    if (strncmp(p, "null", 4) == 0) return p + 4;

    /* Number */
    const char *start = p;
    if (*p == '-') p++;
    if (*p == '0') {
        p++;
    } else if (*p >= '1' && *p <= '9') {
        while (*p >= '0' && *p <= '9') p++;
    } else {
        return NULL;
    }
    if (*p == '.') {
        p++;
        if (*p < '0' || *p > '9') return NULL;
        while (*p >= '0' && *p <= '9') p++;
    }
    if (*p == 'e' || *p == 'E') {
        p++;
        if (*p == '+' || *p == '-') p++;
        if (*p < '0' || *p > '9') return NULL;
        while (*p >= '0' && *p <= '9') p++;
    }
    return (p > start) ? p : NULL;
}

static const char *json_skip_value(const char *p) {
    return json_skip_value_depth(p, 0);
}

static const char *json_find_value_start(const char *obj, const char *key) {
    if (!obj || !key) return NULL;
    const char *p = json_skip_ws(obj);
    if (*p != '{') return NULL;
    p = json_skip_ws(p + 1);
    if (*p == '}') return NULL;

    for (;;) {
        if (*p != '"') return NULL;
        char kbuf[128];
        bool trunc = false;
        p = json_parse_string_raw(p, kbuf, sizeof(kbuf), &trunc);
        if (!p) return NULL;
        p = json_skip_ws(p);
        if (*p != ':') return NULL;
        p = json_skip_ws(p + 1);
        if (!trunc && strcmp(kbuf, key) == 0) {
            return p;
        }
        p = json_skip_value(p);
        if (!p) return NULL;
        p = json_skip_ws(p);
        if (*p == ',') {
            p = json_skip_ws(p + 1);
            continue;
        }
        return NULL;
    }
}

static bool json_find_double(const char *obj, const char *key, double *out) {
    const char *p = json_find_value_start(obj, key);
    if (!p) return false;
    char *end = NULL;
    errno = 0;
    double v = strtod(p, &end);
    if (end == p || errno == ERANGE || !isfinite(v)) return false;
    if (*end != '\0' && *end != ',' && *end != '}' && *end != ']' &&
        *end != ' ' && *end != '\t' && *end != '\n' && *end != '\r') {
        return false;
    }
    *out = v;
    return true;
}

static bool json_find_str(const char *obj, const char *key, char *out, size_t cap) {
    if (!out || cap == 0) return false;
    const char *p = json_find_value_start(obj, key);
    if (!p || *p != '"') return false;
    return json_parse_string_raw(p, out, cap, NULL) != NULL;
}

static bool json_find_str_array(const char *obj, const char *key, char out[][CUSTOM_PATH_LEN], int max_items, int *out_count) {
    const char *p = json_find_value_start(obj, key);
    if (!p || *p != '[') return false;
    p = json_skip_ws(p + 1);
    int count = 0;
    if (*p == ']') {
        *out_count = 0;
        return true;
    }
    for (;;) {
        if (*p == '"') {
            char item[CUSTOM_PATH_LEN];
            bool trunc = false;
            p = json_parse_string_raw(p, item, sizeof(item), &trunc);
            if (!p) return false;
            if (!trunc && item[0] && count < max_items) {
                safe_strcpy(out[count], CUSTOM_PATH_LEN, item);
                count++;
            }
        } else {
            p = json_skip_value(p);
            if (!p) return false;
        }
        p = json_skip_ws(p);
        if (*p == ',') {
            p = json_skip_ws(p + 1);
            continue;
        }
        if (*p == ']') {
            *out_count = count;
            return true;
        }
        return false;
    }
}

/* ---------- URL & Query Helpers ---------- */
static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool url_decode(const char *src, size_t srclen, char *dst, size_t dstcap, bool reject_nul) {
    if (!dst || dstcap == 0) return false;
    size_t j = 0;
    for (size_t i = 0; i < srclen && j + 1 < dstcap; i++) {
        char ch;
        if (src[i] == '%' && i + 2 < srclen) {
            int h1 = hex_val(src[i + 1]);
            int h2 = hex_val(src[i + 2]);
            if (h1 >= 0 && h2 >= 0) {
                ch = (char)((h1 << 4) | h2);
                if (ch == '\0' && reject_nul) {
                    dst[0] = '\0';
                    return false;
                }
                dst[j++] = ch;
                i += 2;
                continue;
            }
        } else if (src[i] == '+') {
            dst[j++] = ' ';
            continue;
        }
        if (src[i] == '\0' && reject_nul) {
            dst[0] = '\0';
            return false;
        }
        dst[j++] = src[i];
    }
    dst[j] = '\0';
    return true;
}

static bool query_get(const char *query, const char *key, char *out, size_t outcap) {
    if (!out || outcap == 0) return false;
    out[0] = '\0';
    if (!query || !*query || !key) return false;
    size_t klen = strlen(key);
    const char *p = query;
    while (*p) {
        const char *amp = strchr(p, '&');
        size_t partlen = amp ? (size_t)(amp - p) : strlen(p);
        const char *eq = memchr(p, '=', partlen);
        if (eq && (size_t)(eq - p) == klen && memcmp(p, key, klen) == 0) {
            size_t vlen = partlen - klen - 1;
            if (!url_decode(eq + 1, vlen, out, outcap, true)) return false;
            return true;
        }
        if (!amp) break;
        p = amp + 1;
    }
    return false;
}

/* ---------- Subprocess Capture (Zero shell / Zero popen) ---------- */
static void set_nonblock(int fd) {
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0) fcntl(fd, F_SETFL, fl | O_NONBLOCK);
}

static int exec_capture(char *const argv[], const char *stdin_data, size_t stdin_len, StrBuf *out, size_t max_out) {
    if (!argv || !argv[0]) return -1;

    int stdout_pipe[2] = { -1, -1 };
    int stdin_pipe[2] = { -1, -1 };
    bool use_stdin = (stdin_data != NULL);

    if (pipe(stdout_pipe) != 0) return -1;
    if (use_stdin && pipe(stdin_pipe) != 0) {
        close(stdout_pipe[0]);
        close(stdout_pipe[1]);
        return -1;
    }

    int devnull = open("/dev/null", O_RDWR);

    posix_spawn_file_actions_t fa;
    if (posix_spawn_file_actions_init(&fa) != 0) {
        if (devnull >= 0) close(devnull);
        close(stdout_pipe[0]);
        close(stdout_pipe[1]);
        if (use_stdin) { close(stdin_pipe[0]); close(stdin_pipe[1]); }
        return -1;
    }

    posix_spawn_file_actions_adddup2(&fa, stdout_pipe[1], STDOUT_FILENO);
    posix_spawn_file_actions_addclose(&fa, stdout_pipe[0]);
    if (stdout_pipe[1] != STDOUT_FILENO) posix_spawn_file_actions_addclose(&fa, stdout_pipe[1]);

    if (devnull >= 0) {
        posix_spawn_file_actions_adddup2(&fa, devnull, STDERR_FILENO);
    }

    if (use_stdin) {
        posix_spawn_file_actions_adddup2(&fa, stdin_pipe[0], STDIN_FILENO);
        posix_spawn_file_actions_addclose(&fa, stdin_pipe[1]);
        if (stdin_pipe[0] != STDIN_FILENO) posix_spawn_file_actions_addclose(&fa, stdin_pipe[0]);
    } else if (devnull >= 0) {
        posix_spawn_file_actions_adddup2(&fa, devnull, STDIN_FILENO);
    }

    if (devnull >= 0 && devnull != STDERR_FILENO && devnull != STDIN_FILENO && devnull != STDOUT_FILENO) {
        posix_spawn_file_actions_addclose(&fa, devnull);
    }

    pid_t pid = -1;
    int sp_rc = posix_spawnp(&pid, argv[0], &fa, NULL, argv, environ);

    posix_spawn_file_actions_destroy(&fa);
    if (devnull >= 0) close(devnull);
    close(stdout_pipe[1]);
    if (use_stdin) close(stdin_pipe[0]);

    if (sp_rc != 0) {
        close(stdout_pipe[0]);
        if (use_stdin) close(stdin_pipe[1]);
        return -1;
    }

    int in_fd = use_stdin ? stdin_pipe[1] : -1;
    int out_fd = stdout_pipe[0];
    size_t in_off = 0;
    size_t out_total = 0;

    if (in_fd >= 0) {
        if (stdin_len == 0) {
            close(in_fd);
            in_fd = -1;
        } else {
            set_nonblock(in_fd);
        }
    }
    set_nonblock(out_fd);

    char chunk[4096];
    while (in_fd >= 0 || out_fd >= 0) {
        struct pollfd pfds[2];
        nfds_t nfds = 0;
        int in_idx = -1, out_idx = -1;

        if (in_fd >= 0) {
            in_idx = (int)nfds;
            pfds[nfds].fd = in_fd;
            pfds[nfds].events = POLLOUT;
            pfds[nfds].revents = 0;
            nfds++;
        }
        if (out_fd >= 0) {
            out_idx = (int)nfds;
            pfds[nfds].fd = out_fd;
            pfds[nfds].events = POLLIN;
            pfds[nfds].revents = 0;
            nfds++;
        }

        int pr = poll(pfds, nfds, -1);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }

        if (in_idx >= 0 && (pfds[in_idx].revents & (POLLOUT | POLLERR | POLLHUP | POLLNVAL))) {
            ssize_t w = write(in_fd, stdin_data + in_off, stdin_len - in_off);
            if (w > 0) {
                in_off += (size_t)w;
                if (in_off >= stdin_len) {
                    close(in_fd);
                    in_fd = -1;
                }
            } else if (w < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) {
                /* retry */
            } else {
                close(in_fd);
                in_fd = -1;
            }
        }

        if (out_idx >= 0 && (pfds[out_idx].revents & (POLLIN | POLLERR | POLLHUP | POLLNVAL))) {
            ssize_t r = read(out_fd, chunk, sizeof(chunk));
            if (r > 0) {
                if (out && !out->failed && out_total < max_out) {
                    size_t avail = max_out - out_total;
                    size_t take = (size_t)r < avail ? (size_t)r : avail;
                    sb_append_n(out, chunk, take);
                    out_total += take;
                }
            } else if (r == 0) {
                close(out_fd);
                out_fd = -1;
            } else if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) {
                /* retry */
            } else {
                close(out_fd);
                out_fd = -1;
            }
        }
    }

    if (in_fd >= 0) close(in_fd);
    if (out_fd >= 0) close(out_fd);

    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

/* ---------- Settings ---------- */
typedef struct {
    char lang[8];
    char accent[24];
    char chartPalette[256];
    char currency[8];
    double usdToJpy;
    double dailyCostUsd;
    double weeklyCostUsd;
    double monthlyCostUsd;
    double window5hTokens;
    double window7dTokens;
    int scanIntervalSec;
    char customScanPaths[MAX_CUSTOM_PATHS][CUSTOM_PATH_LEN];
    int customScanPathCount;
} AppSettings;

static void default_settings(AppSettings *s) {
    memset(s, 0, sizeof(*s));
    safe_strcpy(s->lang, sizeof(s->lang), "ja");
    safe_strcpy(s->accent, sizeof(s->accent), "blue");
    safe_strcpy(s->chartPalette, sizeof(s->chartPalette), "#f4f4f5,#9b8afb,#2dd4bf,#fb923c,#38bdf8,#f472b6,#facc15");
    safe_strcpy(s->currency, sizeof(s->currency), "USD");
    s->usdToJpy = 155.0;
    s->dailyCostUsd = 20.0;
    s->weeklyCostUsd = 100.0;
    s->monthlyCostUsd = 300.0;
    s->window5hTokens = 50000000.0;
    s->window7dTokens = 400000000.0;
    s->scanIntervalSec = 300;
    s->customScanPathCount = 0;
}

static void write_scan_interval_file(int sec) {
    if (sec <= 0) sec = 0;
    else if (sec < 30) sec = 30;

    char dir_path[MAX_PATH_LEN];
    int dn = snprintf(dir_path, sizeof(dir_path), "%s/data", g_project_dir);
    if (dn > 0 && (size_t)dn < sizeof(dir_path)) {
        mkdir(dir_path, 0755);
    }

    char tmp_path[MAX_PATH_LEN];
    char final_path[MAX_PATH_LEN];
    int tn = snprintf(tmp_path, sizeof(tmp_path), "%s/data/.scan_interval.%d.tmp", g_project_dir, (int)getpid());
    int fn = snprintf(final_path, sizeof(final_path), "%s/data/.scan_interval", g_project_dir);
    if (tn < 0 || (size_t)tn >= sizeof(tmp_path) || fn < 0 || (size_t)fn >= sizeof(final_path)) return;

    FILE *fp = fopen(tmp_path, "w");
    if (!fp) return;
    bool ok = (fprintf(fp, "%d\n", sec) > 0 && fflush(fp) == 0);
    if (fclose(fp) != 0) ok = false;
    if (ok) {
        chmod(tmp_path, 0600);
        if (rename(tmp_path, final_path) != 0) unlink(tmp_path);
    } else {
        unlink(tmp_path);
    }
}

static sqlite3 *db_open(bool rw) {
    sqlite3 *db = NULL;
    int flags = rw ? (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE) : SQLITE_OPEN_READWRITE;
    if (sqlite3_open_v2(g_db_path, &db, flags, NULL) != SQLITE_OK) {
        if (db) sqlite3_close(db);
        return NULL;
    }
    if (rw) {
        chmod(g_db_path, 0600);
    }
    sqlite3_busy_timeout(db, 3000);
    sqlite3_exec(db, rw
        ? "PRAGMA cache_size = -64; PRAGMA temp_store = FILE;"
        : "PRAGMA query_only = ON; PRAGMA cache_size = -64; PRAGMA temp_store = FILE;",
        NULL, NULL, NULL);
    return db;
}

static void apply_settings_json(const char *val, AppSettings *s) {
    if (!val || !s) return;
    char buf[24];
    char pal[256];
    if (json_find_str(val, "lang", buf, sizeof(buf)) && buf[0]) safe_strcpy(s->lang, sizeof(s->lang), buf);
    if (json_find_str(val, "accent", buf, sizeof(buf)) && buf[0]) safe_strcpy(s->accent, sizeof(s->accent), buf);
    if (json_find_str(val, "chartPalette", pal, sizeof(pal)) && pal[0]) safe_strcpy(s->chartPalette, sizeof(s->chartPalette), pal);
    if (json_find_str(val, "currency", buf, sizeof(buf)) && buf[0]) safe_strcpy(s->currency, sizeof(s->currency), buf);

    double tmp_d;
    if (json_find_double(val, "usdToJpy", &tmp_d) && tmp_d > 0.0) s->usdToJpy = tmp_d;

    const char *lim = json_find_value_start(val, "limits");
    if (lim && *lim == '{') {
        if (json_find_double(lim, "dailyCostUsd", &tmp_d) && tmp_d >= 0.0) s->dailyCostUsd = tmp_d;
        if (json_find_double(lim, "weeklyCostUsd", &tmp_d) && tmp_d >= 0.0) s->weeklyCostUsd = tmp_d;
        if (json_find_double(lim, "monthlyCostUsd", &tmp_d) && tmp_d >= 0.0) s->monthlyCostUsd = tmp_d;
        if (json_find_double(lim, "window5hTokens", &tmp_d) && tmp_d >= 0.0) s->window5hTokens = tmp_d;
        if (json_find_double(lim, "window7dTokens", &tmp_d) && tmp_d >= 0.0) s->window7dTokens = tmp_d;
    } else {
        if (json_find_double(val, "dailyCostUsd", &tmp_d) && tmp_d >= 0.0) s->dailyCostUsd = tmp_d;
        if (json_find_double(val, "weeklyCostUsd", &tmp_d) && tmp_d >= 0.0) s->weeklyCostUsd = tmp_d;
        if (json_find_double(val, "monthlyCostUsd", &tmp_d) && tmp_d >= 0.0) s->monthlyCostUsd = tmp_d;
        if (json_find_double(val, "window5hTokens", &tmp_d) && tmp_d >= 0.0) s->window5hTokens = tmp_d;
        if (json_find_double(val, "window7dTokens", &tmp_d) && tmp_d >= 0.0) s->window7dTokens = tmp_d;
    }

    if (json_find_double(val, "scanIntervalSec", &tmp_d)) {
        int iv;
        if (tmp_d <= 0.0) iv = 0;
        else if (tmp_d < 30.0) iv = 30;
        else if (tmp_d > 86400.0 * 365.0) iv = 86400 * 365;
        else iv = (int)tmp_d;
        s->scanIntervalSec = iv;
    }

    int count = 0;
    if (json_find_str_array(val, "customScanPaths", s->customScanPaths, MAX_CUSTOM_PATHS, &count)) {
        s->customScanPathCount = count;
    }
}

static void db_load_settings(sqlite3 *db, AppSettings *s) {
    default_settings(s);
    if (!db) return;
    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(db, "SELECT value FROM settings WHERE key = 'app_settings'", -1, &st, NULL) == SQLITE_OK) {
        if (sqlite3_step(st) == SQLITE_ROW) {
            const char *val = (const char *)sqlite3_column_text(st, 0);
            if (val) apply_settings_json(val, s);
        }
        sqlite3_finalize(st);
    }
}

static void append_settings_json(StrBuf *sb, const AppSettings *s) {
    sb_append(sb, "{\"lang\":"); sb_json_str(sb, s->lang);
    sb_append(sb, ",\"accent\":"); sb_json_str(sb, s->accent);
    sb_append(sb, ",\"chartPalette\":"); sb_json_str(sb, s->chartPalette);
    sb_append(sb, ",\"currency\":"); sb_json_str(sb, strcmp(s->currency, "JPY") == 0 ? "JPY" : "USD");
    sb_printf(sb,
        ",\"usdToJpy\":%.4f,\"scanIntervalSec\":%d,\"customScanPaths\":[",
        s->usdToJpy, s->scanIntervalSec);
    for (int i = 0; i < s->customScanPathCount; i++) {
        if (i > 0) sb_append_n(sb, ",", 1);
        sb_json_str(sb, s->customScanPaths[i]);
    }
    sb_printf(sb,
        "],\"limits\":{\"dailyCostUsd\":%.4f,\"weeklyCostUsd\":%.4f,\"monthlyCostUsd\":%.4f,"
        "\"window5hTokens\":%.0f,\"window7dTokens\":%.0f}}",
        s->dailyCostUsd, s->weeklyCostUsd, s->monthlyCostUsd,
        s->window5hTokens, s->window7dTokens);
}

/* ---------- Network Info & Origin Validation ---------- */
static bool parse_ipv4_strict(const char *s, unsigned *a, unsigned *b, unsigned *c, unsigned *d) {
    if (!s || !*s) return false;
    unsigned oct[4] = {0, 0, 0, 0};
    const char *p = s;
    for (int i = 0; i < 4; i++) {
        if (*p < '0' || *p > '9') return false;
        char first = *p;
        unsigned val = 0;
        int digits = 0;
        while (*p >= '0' && *p <= '9') {
            val = val * 10u + (unsigned)(*p - '0');
            if (val > 255u || ++digits > 3) return false;
            p++;
        }
        if (digits > 1 && first == '0') return false;
        oct[i] = val;
        if (i < 3) {
            if (*p != '.') return false;
            p++;
        }
    }
    if (*p != '\0') return false;
    if (a) *a = oct[0];
    if (b) *b = oct[1];
    if (c) *c = oct[2];
    if (d) *d = oct[3];
    return true;
}

static bool is_tailscale_ip(const char *ip) {
    unsigned a, b, c, d;
    if (!parse_ipv4_strict(ip, &a, &b, &c, &d)) return false;
    return a == 100 && b >= 64 && b <= 127;
}

static bool is_allowed_origin(const char *origin) {
    if (!origin || !origin[0]) return true;
    const char *rest = NULL;
    if (strncmp(origin, "http://", 7) == 0) rest = origin + 7;
    else if (strncmp(origin, "https://", 8) == 0) rest = origin + 8;
    else return false;

    if (!*rest) return false;
    char host[256];
    size_t hlen = 0;
    const char *p = rest;
    while (*p && *p != ':') {
        unsigned char c = (unsigned char)*p;
        if (!(isalnum(c) || c == '.' || c == '-')) return false;
        if (hlen + 1 >= sizeof(host)) return false;
        host[hlen++] = (char)c;
        p++;
    }
    if (hlen == 0) return false;
    host[hlen] = '\0';

    if (*p == ':') {
        p++;
        if (!*p) return false;
        unsigned long port = 0;
        int digits = 0;
        while (*p) {
            if (*p < '0' || *p > '9') return false;
            port = port * 10ul + (unsigned long)(*p - '0');
            if (++digits > 5 || port > 65535ul) return false;
            p++;
        }
        if (port == 0) return false;
    }

    if (strcmp(host, "127.0.0.1") == 0 || strcasecmp(host, "localhost") == 0) return true;
    if (g_ts_dns[0] && strcasecmp(host, g_ts_dns) == 0) return true;

    unsigned a, b, c, d;
    if (parse_ipv4_strict(host, &a, &b, &c, &d)) {
        if (a == 100 && b >= 64 && b <= 127) return true;
        if (a == 192 && b == 168) return true;
        if (a == 10) return true;
        if (a == 172 && b >= 16 && b <= 31) return true;
    }
    return false;
}

static void detect_tailscale_dns_once(void) {
    static const char *const bins[] = {
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
        "tailscale",
        NULL
    };
    for (int i = 0; bins[i]; i++) {
        char *argv[] = { (char *)bins[i], (char *)"status", (char *)"--json", NULL };
        StrBuf out;
        sb_init(&out, 4096);
        int rc = exec_capture(argv, NULL, 0, &out, 1024 * 1024);
        if (rc == 0 && !out.failed && out.len > 0) {
            const char *self = json_find_value_start(out.data, "Self");
            if (self && *self == '{') {
                char dns[256];
                if (json_find_str(self, "DNSName", dns, sizeof(dns)) && dns[0]) {
                    size_t l = strlen(dns);
                    if (l > 0 && dns[l - 1] == '.') dns[l - 1] = '\0';
                    safe_strcpy(g_ts_dns, sizeof(g_ts_dns), dns);
                    sb_free(&out);
                    return;
                }
            }
        }
        sb_free(&out);
    }
}

static void get_ips(char *ts_ip, size_t ts_cap, char *lan_ip, size_t lan_cap) {
    if (ts_ip && ts_cap > 0) ts_ip[0] = '\0';
    if (lan_ip && lan_cap > 0) lan_ip[0] = '\0';
    struct ifaddrs *ifaddr = NULL;
    if (getifaddrs(&ifaddr) != 0) return;
    for (struct ifaddrs *ifa = ifaddr; ifa; ifa = ifa->ifa_next) {
        if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
        if (ifa->ifa_flags & IFF_LOOPBACK) continue;
        char ip[INET_ADDRSTRLEN];
        struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
        if (!inet_ntop(AF_INET, &sin->sin_addr, ip, sizeof(ip))) continue;
        if (is_tailscale_ip(ip)) {
            if (ts_ip && ts_cap > 0 && !ts_ip[0]) safe_strcpy(ts_ip, ts_cap, ip);
        } else {
            if (lan_ip && lan_cap > 0 && !lan_ip[0]) safe_strcpy(lan_ip, lan_cap, ip);
        }
    }
    freeifaddrs(ifaddr);
}

static bool is_loopback_host(const char *host) {
    if (!host || !host[0]) return true;
    return strcmp(host, "127.0.0.1") == 0 || strcasecmp(host, "localhost") == 0 || strcmp(host, "::1") == 0;
}

static void append_network_json(StrBuf *sb) {
    char ts_ip[64], lan_ip[64], hn[128];
    get_ips(ts_ip, sizeof(ts_ip), lan_ip, sizeof(lan_ip));
    if (gethostname(hn, sizeof(hn) - 1) == 0) {
        hn[sizeof(hn) - 1] = '\0';
    } else {
        safe_strcpy(hn, sizeof(hn), "localhost");
    }

    char u_local[128], u_ts_ip[128] = "", u_ts_dns[320] = "", u_lan[128] = "";
    snprintf(u_local, sizeof(u_local), "http://127.0.0.1:%d", g_port);
    if (ts_ip[0]) snprintf(u_ts_ip, sizeof(u_ts_ip), "http://%s:%d", ts_ip, g_port);
    if (g_ts_dns[0]) snprintf(u_ts_dns, sizeof(u_ts_dns), "http://%s:%d", g_ts_dns, g_port);
    if (lan_ip[0]) snprintf(u_lan, sizeof(u_lan), "http://%s:%d", lan_ip, g_port);
    const char *mob = is_loopback_host(g_host)
        ? u_local
        : (u_ts_dns[0] ? u_ts_dns : (u_ts_ip[0] ? u_ts_ip : (u_lan[0] ? u_lan : u_local)));

    sb_append(sb, "{\"host\":"); sb_json_str(sb, g_host);
    sb_printf(sb, ",\"port\":%d,\"hostname\":", g_port); sb_json_str(sb, hn);
    sb_printf(sb, ",\"tailscale\":{\"available\":%s,\"ip\":", (ts_ip[0] || g_ts_dns[0]) ? "true" : "false");
    sb_json_str(sb, ts_ip[0] ? ts_ip : NULL);
    sb_append(sb, ",\"dnsName\":"); sb_json_str(sb, g_ts_dns[0] ? g_ts_dns : NULL);
    sb_append(sb, "},\"urls\":{\"local\":"); sb_json_str(sb, u_local);
    sb_append(sb, ",\"tailscaleIp\":"); sb_json_str(sb, u_ts_ip[0] ? u_ts_ip : NULL);
    sb_append(sb, ",\"tailscaleDns\":"); sb_json_str(sb, u_ts_dns[0] ? u_ts_dns : NULL);
    sb_append(sb, ",\"lan\":"); sb_json_str(sb, u_lan[0] ? u_lan : NULL);
    sb_append(sb, "},\"mobileUrl\":"); sb_json_str(sb, mob);
    sb_append(sb, "}");
}

/* ---------- Range & Filter Parsing ---------- */
typedef struct {
    char range[16];
    char granularity[16];
    char provider[64];
    char model[128];
    bool has_since;
    bool has_until;
    int64_t since_ms;
    int64_t until_ms;
} QueryFilter;

static int64_t parse_date_ms(const char *ymd, bool end_of_day) {
    int y, m, d;
    if (sscanf(ymd, "%d-%d-%d", &y, &m, &d) != 3) return 0;
    struct tm tm_v;
    memset(&tm_v, 0, sizeof(tm_v));
    tm_v.tm_year = y - 1900; tm_v.tm_mon = m - 1; tm_v.tm_mday = d;
    tm_v.tm_hour = end_of_day ? 23 : 0; tm_v.tm_min = end_of_day ? 59 : 0; tm_v.tm_sec = end_of_day ? 59 : 0;
    tm_v.tm_isdst = -1;
    time_t t = mktime(&tm_v);
    return (int64_t)t * 1000LL + (end_of_day ? 999LL : 0LL);
}

static int64_t local_day_start_ms(int days_ago) {
    time_t now_t = time(NULL);
    struct tm lt;
    localtime_r(&now_t, &lt);
    lt.tm_hour = 0;
    lt.tm_min = 0;
    lt.tm_sec = 0;
    lt.tm_mday -= days_ago;
    lt.tm_isdst = -1;
    return (int64_t)mktime(&lt) * 1000LL;
}

static void parse_filter(const char *query, QueryFilter *f) {
    memset(f, 0, sizeof(*f));
    safe_strcpy(f->range, sizeof(f->range), "7d");
    safe_strcpy(f->granularity, sizeof(f->granularity), "day");
    safe_strcpy(f->provider, sizeof(f->provider), "all");
    safe_strcpy(f->model, sizeof(f->model), "all");

    char tmp[128];
    if (query_get(query, "range", tmp, sizeof(tmp)) && tmp[0]) safe_strcpy(f->range, sizeof(f->range), tmp);
    if (query_get(query, "granularity", tmp, sizeof(tmp)) && tmp[0]) safe_strcpy(f->granularity, sizeof(f->granularity), tmp);
    if (query_get(query, "provider", tmp, sizeof(tmp)) && tmp[0]) safe_strcpy(f->provider, sizeof(f->provider), tmp);
    if (query_get(query, "model", tmp, sizeof(tmp)) && tmp[0]) safe_strcpy(f->model, sizeof(f->model), tmp);

    int64_t now = now_ms();
    if (strcmp(f->range, "24h") == 0) { f->has_since = true; f->since_ms = now - 24LL * 3600000LL; }
    else if (strcmp(f->range, "7d") == 0) { f->has_since = true; f->since_ms = local_day_start_ms(6); }
    else if (strcmp(f->range, "30d") == 0) { f->has_since = true; f->since_ms = local_day_start_ms(29); }
    else if (strcmp(f->range, "90d") == 0) { f->has_since = true; f->since_ms = local_day_start_ms(89); }
    else if (strcmp(f->range, "1y") == 0) { f->has_since = true; f->since_ms = local_day_start_ms(364); }
    else if (strcmp(f->range, "custom") == 0) {
        if (query_get(query, "since", tmp, sizeof(tmp)) && tmp[0]) {
            int64_t ms = parse_date_ms(tmp, false);
            if (ms > 0) { f->has_since = true; f->since_ms = ms; }
        }
        if (query_get(query, "until", tmp, sizeof(tmp)) && tmp[0]) {
            int64_t ms = parse_date_ms(tmp, true);
            if (ms > 0) { f->has_until = true; f->until_ms = ms; }
        }
    }
}

static void build_where(const QueryFilter *f, char *buf, size_t cap) {
    buf[0] = '\0';
    bool first = true;
    #define ADD_CLAUSE(c) do { \
        size_t cur = strlen(buf); \
        if (cur + 1 < cap) strncat(buf, first ? " WHERE " : " AND ", cap - cur - 1); \
        cur = strlen(buf); \
        if (cur + 1 < cap) strncat(buf, c, cap - cur - 1); \
        first = false; \
    } while (0)
    if (f->has_since) ADD_CLAUSE("ts_ms >= ?");
    if (f->has_until) ADD_CLAUSE("ts_ms <= ?");
    if (strcmp(f->provider, "all") != 0) ADD_CLAUSE("provider = ?");
    if (strcmp(f->model, "all") != 0) ADD_CLAUSE("model = ?");
    #undef ADD_CLAUSE
}

static int bind_where(sqlite3_stmt *st, const QueryFilter *f) {
    int idx = 1;
    if (f->has_since) sqlite3_bind_int64(st, idx++, f->since_ms);
    if (f->has_until) sqlite3_bind_int64(st, idx++, f->until_ms);
    if (strcmp(f->provider, "all") != 0) sqlite3_bind_text(st, idx++, f->provider, -1, SQLITE_TRANSIENT);
    if (strcmp(f->model, "all") != 0) sqlite3_bind_text(st, idx++, f->model, -1, SQLITE_TRANSIENT);
    return idx;
}

static const char *bucket_expr(const char *gran) {
    if (strcmp(gran, "hour") == 0) return "hour";
    if (strcmp(gran, "week") == 0) return "date(day, '-' || ((CAST(strftime('%w', day) AS INTEGER) + 6) % 7) || ' days')";
    if (strcmp(gran, "month") == 0) return "substr(day, 1, 7)";
    return "day";
}

/* ---------- API Handlers (Zero Session Data) ---------- */
static void handle_overview(sqlite3 *db, const char *query, StrBuf *sb) {
    QueryFilter f;
    parse_filter(query, &f);
    AppSettings settings;
    db_load_settings(db, &settings);

    char where[256];
    build_where(&f, where, sizeof(where));
    const char *bexpr = bucket_expr(f.granularity);

    sb_append(sb, "{\"settings\":");
    append_settings_json(sb, &settings);

    sqlite3_stmt *st = NULL;
    sb_append(sb, ",\"bounds\":");
    if (sqlite3_prepare_v2(db, "SELECT MIN(ts_ms), MAX(ts_ms), MIN(day), MAX(day), COUNT(*) FROM events", -1, &st, NULL) == SQLITE_OK && sqlite3_step(st) == SQLITE_ROW) {
        sb_printf(sb, "{\"minTs\":%lld,\"maxTs\":%lld,\"minDay\":",
            (long long)sqlite3_column_int64(st, 0), (long long)sqlite3_column_int64(st, 1));
        sb_json_str(sb, (const char *)sqlite3_column_text(st, 2));
        sb_append(sb, ",\"maxDay\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 3));
        sb_printf(sb, ",\"totalEvents\":%lld}", (long long)sqlite3_column_int64(st, 4));
    } else sb_append(sb, "{}");
    sqlite3_finalize(st);

    sb_append(sb, ",\"providers\":[");
    if (sqlite3_prepare_v2(db, "SELECT provider, COUNT(*), SUM(total_tokens), SUM(cost_usd) FROM events GROUP BY provider ORDER BY SUM(cost_usd) DESC", -1, &st, NULL) == SQLITE_OK) {
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb, ",\"requests\":%lld,\"tokens\":%lld,\"cost\":%.6f}",
                (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2), sqlite3_column_double(st, 3));
        }
    }
    sqlite3_finalize(st);

    sb_append(sb, "],\"models\":[");
    if (sqlite3_prepare_v2(db, "SELECT model, provider, COUNT(*), SUM(total_tokens), SUM(cost_usd) FROM events GROUP BY model, provider ORDER BY SUM(cost_usd) DESC LIMIT 60", -1, &st, NULL) == SQLITE_OK) {
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"model\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_printf(sb, ",\"requests\":%lld,\"tokens\":%lld,\"cost\":%.6f}",
                (long long)sqlite3_column_int64(st, 2), (long long)sqlite3_column_int64(st, 3), sqlite3_column_double(st, 4));
        }
    }
    sqlite3_finalize(st);

    char sql[1024];
    snprintf(sql, sizeof(sql),
        "SELECT COUNT(*), COUNT(DISTINCT day), "
        "COALESCE(SUM(input_tokens),0), COALESCE(SUM(cached_input_tokens),0), COALESCE(SUM(cache_write_tokens),0), "
        "COALESCE(SUM(output_tokens),0), COALESCE(SUM(reasoning_tokens),0), COALESCE(SUM(total_tokens),0), "
        "COALESCE(SUM(cost_usd),0), COALESCE(SUM(cache_savings_usd),0), "
        "COALESCE(SUM(input_cost_usd),0), COALESCE(SUM(cache_cost_usd),0), COALESCE(SUM(output_cost_usd),0), "
        "COALESCE(SUM(CASE WHEN is_fast = 1 THEN cost_usd ELSE 0 END),0), "
        "COALESCE(SUM(CASE WHEN is_fast = 0 THEN cost_usd ELSE 0 END),0) "
        "FROM events%s", where);
    sb_append(sb, "],\"totals\":");
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        if (sqlite3_step(st) == SQLITE_ROW) {
            double fast_cost = sqlite3_column_double(st, 13);
            double std_cost = sqlite3_column_double(st, 14);
            sb_printf(sb,
                "{\"requests\":%lld,\"activeDays\":%lld,"
                "\"inputTokens\":%lld,\"cachedInputTokens\":%lld,\"cacheWriteTokens\":%lld,"
                "\"outputTokens\":%lld,\"reasoningTokens\":%lld,\"totalTokens\":%lld,"
                "\"costUsd\":%.6f,\"cacheSavingsUsd\":%.6f,"
                "\"inputCostUsd\":%.6f,\"cacheCostUsd\":%.6f,\"outputCostUsd\":%.6f,"
                "\"fastCostUsd\":%.6f,\"standardCostUsd\":%.6f,\"premiumCostUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 0), (long long)sqlite3_column_int64(st, 1),
                (long long)sqlite3_column_int64(st, 2), (long long)sqlite3_column_int64(st, 3), (long long)sqlite3_column_int64(st, 4),
                (long long)sqlite3_column_int64(st, 5), (long long)sqlite3_column_int64(st, 6), (long long)sqlite3_column_int64(st, 7),
                sqlite3_column_double(st, 8), sqlite3_column_double(st, 9),
                sqlite3_column_double(st, 10), sqlite3_column_double(st, 11), sqlite3_column_double(st, 12),
                fast_cost, std_cost, fast_cost * 0.5);
        } else sb_append(sb, "{}");
    } else sb_append(sb, "{}");
    sqlite3_finalize(st);

    sb_append(sb, ",\"prevTotals\":");
    if (f.has_since) {
        QueryFilter pf = f;
        int64_t end_ms = f.has_until ? f.until_ms : now_ms();
        int64_t span = end_ms - f.since_ms;
        if (span < 3600000LL) span = 3600000LL;
        pf.since_ms = f.since_ms - span;
        pf.until_ms = f.since_ms - 1;
        pf.has_until = true;
        char pwhere[256];
        build_where(&pf, pwhere, sizeof(pwhere));
        snprintf(sql, sizeof(sql),
            "SELECT COUNT(*), COALESCE(SUM(total_tokens),0), COALESCE(SUM(cost_usd),0), COALESCE(SUM(cache_savings_usd),0) FROM events%s",
            pwhere);
        if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
            bind_where(st, &pf);
            if (sqlite3_step(st) == SQLITE_ROW) {
                sb_printf(sb, "{\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f,\"cacheSavingsUsd\":%.6f}",
                    (long long)sqlite3_column_int64(st, 0), (long long)sqlite3_column_int64(st, 1),
                    sqlite3_column_double(st, 2), sqlite3_column_double(st, 3));
            } else sb_append(sb, "null");
        } else sb_append(sb, "null");
        sqlite3_finalize(st);
    } else sb_append(sb, "null");

    snprintf(sql, sizeof(sql),
        "SELECT %s AS b, COUNT(*), SUM(total_tokens), SUM(cost_usd), SUM(cache_savings_usd) "
        "FROM events%s GROUP BY b ORDER BY b ASC", bexpr, where);
    sb_append(sb, ",\"series\":[");
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"bucket\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb, ",\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f,\"cacheSavingsUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2),
                sqlite3_column_double(st, 3), sqlite3_column_double(st, 4));
        }
    }
    sqlite3_finalize(st);

    snprintf(sql, sizeof(sql),
        "SELECT %s AS b, provider, SUM(total_tokens), SUM(cost_usd) "
        "FROM events%s GROUP BY b, provider ORDER BY b ASC", bexpr, where);
    sb_append(sb, "],\"seriesByProvider\":[");
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"bucket\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_printf(sb, ",\"totalTokens\":%lld,\"costUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 2), sqlite3_column_double(st, 3));
        }
    }
    sqlite3_finalize(st);

    snprintf(sql, sizeof(sql),
        "SELECT provider, COUNT(*), SUM(total_tokens), SUM(cost_usd) "
        "FROM events%s GROUP BY provider ORDER BY SUM(cost_usd) DESC", where);
    sb_append(sb, "],\"byProvider\":[");
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb, ",\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2), sqlite3_column_double(st, 3));
        }
    }
    sqlite3_finalize(st);

    snprintf(sql, sizeof(sql),
        "SELECT model, provider, COUNT(*), SUM(input_tokens), SUM(cached_input_tokens), SUM(output_tokens), SUM(total_tokens), SUM(cost_usd) "
        "FROM events%s GROUP BY model, provider ORDER BY SUM(cost_usd) DESC LIMIT 40", where);
    sb_append(sb, "],\"byModel\":[");
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"model\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_printf(sb, ",\"requests\":%lld,\"inputTokens\":%lld,\"cachedInputTokens\":%lld,\"outputTokens\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 2), (long long)sqlite3_column_int64(st, 3), (long long)sqlite3_column_int64(st, 4),
                (long long)sqlite3_column_int64(st, 5), (long long)sqlite3_column_int64(st, 6), sqlite3_column_double(st, 7));
        }
    }
    sqlite3_finalize(st);
    sb_append(sb, "]}");
}

static void query_window(sqlite3 *db, int64_t since_ms, int64_t *reqs, int64_t *toks, double *cost, int64_t *oldest) {
    *reqs = 0; *toks = 0; *cost = 0.0; *oldest = 0;
    sqlite3_stmt *st = NULL;
    const char *sql = since_ms > 0
        ? "SELECT COUNT(*), COALESCE(SUM(total_tokens),0), COALESCE(SUM(cost_usd),0), COALESCE(MIN(ts_ms),0) FROM events WHERE ts_ms >= ?"
        : "SELECT COUNT(*), COALESCE(SUM(total_tokens),0), COALESCE(SUM(cost_usd),0), COALESCE(MIN(ts_ms),0) FROM events";
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        if (since_ms > 0) sqlite3_bind_int64(st, 1, since_ms);
        if (sqlite3_step(st) == SQLITE_ROW) {
            *reqs = sqlite3_column_int64(st, 0);
            *toks = sqlite3_column_int64(st, 1);
            *cost = sqlite3_column_double(st, 2);
            *oldest = sqlite3_column_int64(st, 3);
        }
    }
    sqlite3_finalize(st);
}

static void handle_limits(sqlite3 *db, StrBuf *sb) {
    AppSettings s;
    db_load_settings(db, &s);

    time_t now_t = time(NULL);
    struct tm lt;
    localtime_r(&now_t, &lt);

    struct tm tm_today = lt;
    tm_today.tm_hour = 0; tm_today.tm_min = 0; tm_today.tm_sec = 0; tm_today.tm_isdst = -1;
    int64_t start_today = (int64_t)mktime(&tm_today) * 1000LL;
    struct tm tm_tomorrow = tm_today;
    tm_tomorrow.tm_mday += 1; tm_tomorrow.tm_isdst = -1;
    int64_t end_today = (int64_t)mktime(&tm_tomorrow) * 1000LL;

    struct tm tm_month = tm_today;
    tm_month.tm_mday = 1; tm_month.tm_isdst = -1;
    int64_t start_month = (int64_t)mktime(&tm_month) * 1000LL;
    struct tm tm_next_month = tm_month;
    tm_next_month.tm_mon += 1; tm_next_month.tm_isdst = -1;
    int64_t end_month = (int64_t)mktime(&tm_next_month) * 1000LL;

    int64_t now = now_ms();
    int64_t win5h = now - 5LL * 3600000LL;
    int64_t win7d = now - 7LL * 86400000LL;

    int64_t r5, t5, o5, rt, tt, ot, r7, t7, o7, rm, tm_v, om, ra, ta, oa;
    double c5, ct, c7, cm, ca;
    query_window(db, win5h, &r5, &t5, &c5, &o5);
    query_window(db, start_today, &rt, &tt, &ct, &ot);
    query_window(db, win7d, &r7, &t7, &c7, &o7);
    query_window(db, start_month, &rm, &tm_v, &cm, &om);
    query_window(db, 0, &ra, &ta, &ca, &oa);

    double pct5 = s.window5hTokens > 0 ? (t5 / s.window5hTokens) * 100.0 : 0.0;
    double pctt = s.dailyCostUsd > 0 ? (ct / s.dailyCostUsd) * 100.0 : 0.0;
    double pct7 = s.weeklyCostUsd > 0 ? (c7 / s.weeklyCostUsd) * 100.0 : 0.0;
    double pct7_tok = s.window7dTokens > 0 ? (t7 / s.window7dTokens) * 100.0 : 0.0;
    double pctm = s.monthlyCostUsd > 0 ? (cm / s.monthlyCostUsd) * 100.0 : 0.0;
    int64_t reset5 = o5 > 0 ? o5 + 5LL * 3600000LL : now + 5LL * 3600000LL;
    int64_t reset7 = o7 > 0 ? o7 + 7LL * 86400000LL : now + 7LL * 86400000LL;

    char ts_ip[64], lan_ip[64], mob[320];
    get_ips(ts_ip, sizeof(ts_ip), lan_ip, sizeof(lan_ip));
    if (is_loopback_host(g_host)) snprintf(mob, sizeof(mob), "http://127.0.0.1:%d", g_port);
    else if (g_ts_dns[0]) snprintf(mob, sizeof(mob), "http://%s:%d", g_ts_dns, g_port);
    else if (ts_ip[0]) snprintf(mob, sizeof(mob), "http://%s:%d", ts_ip, g_port);
    else if (lan_ip[0]) snprintf(mob, sizeof(mob), "http://%s:%d", lan_ip, g_port);
    else snprintf(mob, sizeof(mob), "http://127.0.0.1:%d", g_port);

    sb_printf(sb, "{\"nowMs\":%lld,\"lang\":", (long long)now);
    sb_json_str(sb, s.lang);
    sb_append(sb, ",\"accent\":");
    sb_json_str(sb, s.accent);
    sb_printf(sb, ",\"currency\":%s,\"usdToJpy\":%.4f,\"mobileUrl\":",
        strcmp(s.currency, "JPY") == 0 ? "\"JPY\"" : "\"USD\"", s.usdToJpy);
    sb_json_str(sb, mob);

    sb_printf(sb,
        ",\"windows\":{"
        "\"window5h\":{\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f,\"limitTokens\":%.0f,\"pct\":%.2f,\"windowMs\":%lld,\"resetsAtMs\":%lld},"
        "\"today\":{\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f,\"limitCostUsd\":%.2f,\"pct\":%.2f,\"startMs\":%lld,\"resetsAtMs\":%lld},"
        "\"window7d\":{\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f,\"limitCostUsd\":%.2f,\"limitTokens\":%.0f,\"pct\":%.2f,\"tokenPct\":%.2f,\"windowMs\":%lld,\"resetsAtMs\":%lld},"
        "\"month\":{\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f,\"limitCostUsd\":%.2f,\"pct\":%.2f,\"startMs\":%lld,\"resetsAtMs\":%lld},"
        "\"allTime\":{\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}}",
        (long long)r5, (long long)t5, c5, s.window5hTokens, pct5, (long long)(5LL * 3600000LL), (long long)reset5,
        (long long)rt, (long long)tt, ct, s.dailyCostUsd, pctt, (long long)start_today, (long long)end_today,
        (long long)r7, (long long)t7, c7, s.weeklyCostUsd, s.window7dTokens, pct7, pct7_tok, (long long)(7LL * 86400000LL), (long long)reset7,
        (long long)rm, (long long)tm_v, cm, s.monthlyCostUsd, pctm, (long long)start_month, (long long)end_month,
        (long long)ra, (long long)ta, ca);

    sqlite3_stmt *st = NULL;
    sb_append(sb, ",\"providerUsage\":[");
    if (sqlite3_prepare_v2(db,
        "SELECT provider, "
        "SUM(CASE WHEN ts_ms >= ? THEN total_tokens ELSE 0 END), "
        "SUM(CASE WHEN ts_ms >= ? THEN cost_usd ELSE 0 END), "
        "MIN(CASE WHEN ts_ms >= ? THEN ts_ms ELSE NULL END), "
        "SUM(CASE WHEN ts_ms >= ? THEN total_tokens ELSE 0 END), "
        "SUM(CASE WHEN ts_ms >= ? THEN cost_usd ELSE 0 END), "
        "MIN(CASE WHEN ts_ms >= ? THEN ts_ms ELSE NULL END), "
        "SUM(CASE WHEN ts_ms >= ? THEN total_tokens ELSE 0 END), "
        "SUM(CASE WHEN ts_ms >= ? THEN cost_usd ELSE 0 END) "
        "FROM events WHERE ts_ms >= ? GROUP BY provider ORDER BY SUM(cost_usd) DESC", -1, &st, NULL) == SQLITE_OK) {
        int64_t min_bound = start_month < win7d ? start_month : win7d;
        sqlite3_bind_int64(st, 1, win5h);
        sqlite3_bind_int64(st, 2, win5h);
        sqlite3_bind_int64(st, 3, win5h);
        sqlite3_bind_int64(st, 4, win7d);
        sqlite3_bind_int64(st, 5, win7d);
        sqlite3_bind_int64(st, 6, win7d);
        sqlite3_bind_int64(st, 7, start_month);
        sqlite3_bind_int64(st, 8, start_month);
        sqlite3_bind_int64(st, 9, min_bound);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            int64_t p_o5 = sqlite3_column_int64(st, 3);
            int64_t p_o7 = sqlite3_column_int64(st, 6);
            sb_append(sb, "{\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb,
                ",\"w5hTokens\":%lld,\"w5hCost\":%.6f,\"w5hResetMs\":%lld,"
                "\"w7dTokens\":%lld,\"w7dCost\":%.6f,\"w7dResetMs\":%lld,"
                "\"monthTokens\":%lld,\"monthCost\":%.6f,\"monthResetMs\":%lld}",
                (long long)sqlite3_column_int64(st, 1), sqlite3_column_double(st, 2), (long long)(p_o5 > 0 ? p_o5 + 5LL * 3600000LL : now + 5LL * 3600000LL),
                (long long)sqlite3_column_int64(st, 4), sqlite3_column_double(st, 5), (long long)(p_o7 > 0 ? p_o7 + 7LL * 86400000LL : now + 7LL * 86400000LL),
                (long long)sqlite3_column_int64(st, 7), sqlite3_column_double(st, 8), (long long)end_month);
        }
    }
    sqlite3_finalize(st);

    sb_append(sb, "],\"providerQuotas\":[");
    if (sqlite3_prepare_v2(db,
        "SELECT quota_key, provider, window_label, window_minutes, used_percent, resets_at_sec, reset_credits, recorded_at_ms "
        "FROM provider_quotas ORDER BY provider ASC, sort_order ASC, window_minutes ASC", -1, &st, NULL) == SQLITE_OK) {
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"quotaKey\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_append(sb, ",\"windowLabel\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 2));
            sb_printf(sb, ",\"windowMinutes\":%d,\"usedPercent\":%.2f,\"resetsAtMs\":%lld,\"resetCredits\":%d,\"recordedAtMs\":%lld}",
                sqlite3_column_int(st, 3), sqlite3_column_double(st, 4),
                (long long)(sqlite3_column_int64(st, 5) * 1000LL), sqlite3_column_int(st, 6), (long long)sqlite3_column_int64(st, 7));
        }
    }
    sqlite3_finalize(st);

    sb_append(sb, "],\"providerAuth\":[");
    if (sqlite3_prepare_v2(db,
        "SELECT provider, cli_installed, authenticated, plan_type, last_checked_ms, message FROM provider_auth ORDER BY provider ASC", -1, &st, NULL) == SQLITE_OK) {
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb, ",\"cliInstalled\":%s,\"authenticated\":%s,\"planType\":",
                sqlite3_column_int(st, 1) ? "true" : "false",
                sqlite3_column_int(st, 2) ? "true" : "false");
            sb_json_str(sb, (const char *)sqlite3_column_text(st, 3));
            sb_printf(sb, ",\"lastCheckedMs\":%lld,\"message\":", (long long)sqlite3_column_int64(st, 4));
            sb_json_str(sb, (const char *)sqlite3_column_text(st, 5));
            sb_append_n(sb, "}", 1);
        }
    }
    sqlite3_finalize(st);

    sb_append(sb, "],\"providerConnections\":[");
    if (sqlite3_prepare_v2(db,
        "SELECT provider, conn_type, (api_key != ''), cap_5h_tokens, cap_weekly_usd, cap_monthly_usd, updated_at_ms "
        "FROM provider_connections ORDER BY provider ASC", -1, &st, NULL) == SQLITE_OK) {
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"connType\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_printf(sb, ",\"hasApiKey\":%s,\"cap5hTokens\":%.0f,\"capWeeklyUsd\":%.2f,\"capMonthlyUsd\":%.2f,\"updatedAtMs\":%lld}",
                sqlite3_column_int(st, 2) ? "true" : "false",
                sqlite3_column_double(st, 3),
                sqlite3_column_double(st, 4),
                sqlite3_column_double(st, 5),
                (long long)sqlite3_column_int64(st, 6));
        }
    }
    sqlite3_finalize(st);
    sb_append(sb, "]}");
}

static void handle_heatmap(sqlite3 *db, const char *query, StrBuf *sb) {
    QueryFilter f;
    parse_filter(query, &f);
    f.has_since = false; f.has_until = false;
    char where[256], sql[512];
    build_where(&f, where, sizeof(where));
    snprintf(sql, sizeof(sql), "SELECT day, COUNT(*), SUM(total_tokens), SUM(cost_usd) FROM events%s GROUP BY day ORDER BY day ASC", where);

    sb_append(sb, "{\"days\":[");
    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"day\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb, ",\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2), sqlite3_column_double(st, 3));
        }
    }
    sqlite3_finalize(st);
    sb_append(sb, "]}");
}

static void handle_hourly_matrix(sqlite3 *db, const char *query, StrBuf *sb) {
    QueryFilter f;
    parse_filter(query, &f);
    char where[256], sql[512];
    build_where(&f, where, sizeof(where));
    snprintf(sql, sizeof(sql),
        "SELECT CAST(strftime('%%w', day) AS INTEGER), CAST(substr(hour, 12, 2) AS INTEGER), COUNT(*), SUM(total_tokens), SUM(cost_usd) "
        "FROM events%s GROUP BY 1, 2", where);

    sb_append(sb, "{\"cells\":[");
    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK) {
        bind_where(st, &f);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_printf(sb, "{\"dow\":%d,\"hr\":%d,\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}",
                sqlite3_column_int(st, 0), sqlite3_column_int(st, 1),
                (long long)sqlite3_column_int64(st, 2), (long long)sqlite3_column_int64(st, 3), sqlite3_column_double(st, 4));
        }
    }
    sqlite3_finalize(st);
    sb_append(sb, "]}");
}

static void handle_insights(sqlite3 *db, StrBuf *sb) {
    AppSettings s;
    db_load_settings(db, &s);

    time_t now_t = time(NULL);
    struct tm lt;
    localtime_r(&now_t, &lt);
    int cur_day = lt.tm_mday;
    double elapsed_days = (double)(cur_day - 1) + ((double)lt.tm_hour + (double)lt.tm_min / 60.0) / 24.0;
    if (elapsed_days < 0.25) elapsed_days = 0.25;

    struct tm next_m = lt;
    next_m.tm_mday = 1; next_m.tm_mon += 1; next_m.tm_hour = 0; next_m.tm_min = 0; next_m.tm_sec = 0; next_m.tm_isdst = -1;
    time_t t_next = mktime(&next_m);
    struct tm cur_m = lt;
    cur_m.tm_mday = 1; cur_m.tm_hour = 0; cur_m.tm_min = 0; cur_m.tm_sec = 0; cur_m.tm_isdst = -1;
    time_t t_start = mktime(&cur_m);
    int days_in_month = (int)((t_next - t_start + 43200) / 86400);
    if (days_in_month < 28) days_in_month = 30;
    int64_t start_month_ms = (int64_t)t_start * 1000LL;
    int64_t since30d = now_ms() - 30LL * 86400000LL;

    struct tm tn = lt;
    tn.tm_hour = 12; tn.tm_min = 0; tn.tm_sec = 0; tn.tm_isdst = -1;
    time_t today_noon_t = mktime(&tn);

    double month_cost = 0.0;
    int64_t month_reqs = 0;
    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(db, "SELECT COALESCE(SUM(cost_usd),0), COUNT(*) FROM events WHERE ts_ms >= ?", -1, &st, NULL) == SQLITE_OK) {
        sqlite3_bind_int64(st, 1, start_month_ms);
        if (sqlite3_step(st) == SQLITE_ROW) {
            month_cost = sqlite3_column_double(st, 0);
            month_reqs = sqlite3_column_int64(st, 1);
        }
    }
    sqlite3_finalize(st);

    double daily_burn = month_cost / elapsed_days;
    double proj = daily_burn * days_in_month;
    double budget = s.monthlyCostUsd > 0 ? s.monthlyCostUsd : 300.0;
    double proj_pct = (proj / budget) * 100.0;

    int streak = 0;
    if (sqlite3_prepare_v2(db, "SELECT DISTINCT day FROM events ORDER BY day DESC LIMIT 120", -1, &st, NULL) == SQLITE_OK) {
        time_t prev_day_t = 0;
        while (sqlite3_step(st) == SQLITE_ROW) {
            const char *dstr = (const char *)sqlite3_column_text(st, 0);
            int y, m, d;
            if (!dstr || sscanf(dstr, "%d-%d-%d", &y, &m, &d) != 3) break;
            struct tm dt;
            memset(&dt, 0, sizeof(dt));
            dt.tm_year = y - 1900; dt.tm_mon = m - 1; dt.tm_mday = d; dt.tm_hour = 12; dt.tm_isdst = -1;
            time_t cur_t = mktime(&dt);
            if (streak == 0) {
                if (cur_t > today_noon_t + 43200) {
                    continue;
                }
                long age_days = (long)((today_noon_t - cur_t + 43200) / 86400);
                if (age_days > 1) {
                    streak = 0;
                    break;
                }
                streak = 1;
                prev_day_t = cur_t;
            } else {
                long diff_days = (long)((prev_day_t - cur_t + 43200) / 86400);
                if (diff_days == 1) {
                    streak++;
                    prev_day_t = cur_t;
                } else {
                    break;
                }
            }
        }
    }
    sqlite3_finalize(st);

    sb_printf(sb,
        "{\"pacing\":{\"monthCostUsd\":%.6f,\"dailyBurnUsd\":%.6f,\"projectedMonthUsd\":%.6f,"
        "\"monthlyBudget\":%.2f,\"projectedPct\":%.2f,\"elapsedDays\":%d,\"daysInMonth\":%d},"
        "\"streak\":%d,\"avgCostPerReq\":%.6f,\"peakDay\":",
        month_cost, daily_burn, proj, budget, proj_pct, cur_day, days_in_month,
        streak, month_reqs > 0 ? month_cost / (double)month_reqs : 0.0);

    if (sqlite3_prepare_v2(db, "SELECT day, COUNT(*), SUM(total_tokens), SUM(cost_usd) FROM events GROUP BY day ORDER BY SUM(cost_usd) DESC LIMIT 1", -1, &st, NULL) == SQLITE_OK && sqlite3_step(st) == SQLITE_ROW) {
        sb_append(sb, "{\"day\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
        sb_printf(sb, ",\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}",
            (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2), sqlite3_column_double(st, 3));
    } else sb_append(sb, "null");
    sqlite3_finalize(st);

    sb_append(sb, ",\"topDays\":[");
    if (sqlite3_prepare_v2(db,
        "SELECT day, COUNT(*), SUM(total_tokens), SUM(cost_usd) "
        "FROM events WHERE ts_ms >= ? GROUP BY day ORDER BY SUM(cost_usd) DESC LIMIT 8", -1, &st, NULL) == SQLITE_OK) {
        sqlite3_bind_int64(st, 1, since30d);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"day\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_printf(sb, ",\"requests\":%lld,\"totalTokens\":%lld,\"costUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2), sqlite3_column_double(st, 3));
        }
    }
    sqlite3_finalize(st);

    sb_append(sb, "],\"lowCacheModels\":[");
    if (sqlite3_prepare_v2(db,
        "SELECT model, provider, COUNT(*), SUM(input_tokens), SUM(cached_input_tokens), SUM(cost_usd) "
        "FROM events WHERE ts_ms >= ? GROUP BY model, provider HAVING SUM(cost_usd) >= 1.0 "
        "ORDER BY (CAST(SUM(cached_input_tokens) AS REAL) / MAX(1, SUM(input_tokens) + SUM(cached_input_tokens))) ASC LIMIT 6", -1, &st, NULL) == SQLITE_OK) {
        sqlite3_bind_int64(st, 1, since30d);
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"model\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_printf(sb, ",\"requests\":%lld,\"inputTokens\":%lld,\"cachedInputTokens\":%lld,\"costUsd\":%.6f}",
                (long long)sqlite3_column_int64(st, 2), (long long)sqlite3_column_int64(st, 3),
                (long long)sqlite3_column_int64(st, 4), sqlite3_column_double(st, 5));
        }
    }
    sqlite3_finalize(st);
    sb_append(sb, "]}");
}

static void handle_sources(sqlite3 *db, StrBuf *sb) {
    char rates_from[128] = "";
    bool has_rates_from = false;
    bool has_meta_row = false;
    long long rates_count = 0;

    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(db, "SELECT value FROM settings WHERE key = 'rates_meta'", -1, &st, NULL) == SQLITE_OK) {
        if (sqlite3_step(st) == SQLITE_ROW) {
            const char *meta = (const char *)sqlite3_column_text(st, 0);
            if (meta && meta[0]) {
                has_meta_row = true;
                if ((json_find_str(meta, "ratesLoadedFrom", rates_from, sizeof(rates_from)) ||
                     json_find_str(meta, "loadedFrom", rates_from, sizeof(rates_from))) && rates_from[0]) {
                    has_rates_from = true;
                }
                double cnt = 0.0;
                if (json_find_double(meta, "ratesCount", &cnt) || json_find_double(meta, "count", &cnt)) {
                    if (cnt >= 0.0 && cnt < 1e15) rates_count = (long long)cnt;
                }
            }
        }
        sqlite3_finalize(st);
    }

    if (!has_meta_row) {
        char rates_path[MAX_PATH_LEN];
        int rn = snprintf(rates_path, sizeof(rates_path), "%s/data/model-rates.json", g_project_dir);
        struct stat rst;
        if (rn > 0 && (size_t)rn < sizeof(rates_path) && stat(rates_path, &rst) == 0 && S_ISREG(rst.st_mode)) {
            safe_strcpy(rates_from, sizeof(rates_from), "model-rates.json");
            has_rates_from = true;
        }
    }

    sb_append(sb, "{\"ratesLoadedFrom\":");
    sb_json_str(sb, has_rates_from ? rates_from : NULL);
    sb_printf(sb, ",\"ratesCount\":%lld,\"sources\":[", rates_count);

    st = NULL;
    if (sqlite3_prepare_v2(db, "SELECT source_id, provider, label, location, detected, event_count, status FROM scan_sources ORDER BY detected DESC, event_count DESC, label ASC", -1, &st, NULL) == SQLITE_OK) {
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            if (!first) sb_append_n(sb, ",", 1);
            first = false;
            sb_append(sb, "{\"source_id\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 0));
            sb_append(sb, ",\"provider\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 1));
            sb_append(sb, ",\"label\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 2));
            sb_append(sb, ",\"location\":"); sb_json_str(sb, (const char *)sqlite3_column_text(st, 3));
            sb_printf(sb, ",\"detected\":%d,\"event_count\":%lld,\"status\":",
                sqlite3_column_int(st, 4), (long long)sqlite3_column_int64(st, 5));
            sb_json_str(sb, (const char *)sqlite3_column_text(st, 6));
            sb_append_n(sb, "}", 1);
        }
    }
    sqlite3_finalize(st);
    sb_append(sb, "]}");
}

static int handle_save_settings(const char *body, StrBuf *sb) {
    const char *bp = json_skip_ws(body ? body : "");
    if (*bp != '\0') {
        if (*bp != '{') {
            sb_append(sb, "{\"error\":\"Invalid JSON body\"}");
            return 400;
        }
        const char *end = json_skip_value(bp);
        if (!end || *json_skip_ws(end) != '\0') {
            sb_append(sb, "{\"error\":\"Malformed JSON\"}");
            return 400;
        }
    }

    sqlite3 *db = db_open(true);
    if (!db) {
        sb_append(sb, "{\"error\":\"Database unavailable\"}");
        return 500;
    }
    AppSettings s;
    db_load_settings(db, &s);
    if (*bp != '\0') apply_settings_json(bp, &s);

    StrBuf val;
    sb_init(&val, 512);
    append_settings_json(&val, &s);
    if (val.failed) {
        sb_free(&val);
        sqlite3_close(db);
        sb->failed = true;
        return 500;
    }

    sqlite3_stmt *st = NULL;
    if (sqlite3_prepare_v2(db, "INSERT INTO settings(key, value) VALUES('app_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", -1, &st, NULL) == SQLITE_OK) {
        sqlite3_bind_text(st, 1, val.data, -1, SQLITE_TRANSIENT);
        sqlite3_step(st);
    }
    sqlite3_finalize(st);
    sqlite3_close(db);

    write_scan_interval_file(s.scanIntervalSec);

    sb_append(sb, val.data);
    sb_free(&val);
    return sb->failed ? 500 : 200;
}

static void strip_crlf(const char *src, char *dst, size_t cap) {
    if (!dst || cap == 0) return;
    if (!src) { dst[0] = '\0'; return; }
    size_t j = 0;
    for (size_t i = 0; src[i] && j + 1 < cap; i++) {
        if (src[i] == '\r' || src[i] == '\n') continue;
        dst[j++] = src[i];
    }
    dst[j] = '\0';
}

static const char *find_last_json_object(const char *s) {
    if (!s || !*s) return NULL;
    const char *p = s + strlen(s);
    while (p > s) {
        const char *line_end = p;
        while (line_end > s && (line_end[-1] == '\n' || line_end[-1] == '\r')) line_end--;
        if (line_end == s) break;
        const char *line_start = line_end;
        while (line_start > s && line_start[-1] != '\n') line_start--;
        const char *ws = line_start;
        while (ws < line_end && (*ws == ' ' || *ws == '\t')) ws++;
        if (ws < line_end && *ws == '{') return ws;
        const char *brace = memchr(ws, '{', (size_t)(line_end - ws));
        if (brace) {
            const char *end = json_skip_value(brace);
            if (end && *json_skip_ws(end) == '\0') return brace;
        }
        p = line_start;
    }
    return NULL;
}

static int run_oneshot_quotas(const char *subcmd, const char *arg1, const char *arg2, const char *stdin_data, size_t stdin_len, StrBuf *out_json) {
    char script_path[MAX_PATH_LEN];
    int sn = snprintf(script_path, sizeof(script_path), "%s/src/live_quotas.js", g_project_dir);
    if (sn < 0 || (size_t)sn >= sizeof(script_path)) {
        if (out_json) sb_append(out_json, "{\"ok\":false,\"error\":\"script path too long\"}");
        return -1;
    }

    char clean1[512] = "";
    char clean2[4096] = "";
    char *argv[6];
    int argc = 0;
    argv[argc++] = g_node_bin;
    argv[argc++] = script_path;
    argv[argc++] = (char *)subcmd;
    if (arg1) {
        strip_crlf(arg1, clean1, sizeof(clean1));
        argv[argc++] = clean1;
    }
    if (arg2) {
        strip_crlf(arg2, clean2, sizeof(clean2));
        argv[argc++] = clean2;
    }
    argv[argc] = NULL;

    StrBuf tmp;
    if (out_json) sb_init(&tmp, 4096);
    int rc = exec_capture(argv, stdin_data, stdin_len, out_json ? &tmp : NULL, 1024 * 1024);

    if (out_json) {
        if (!tmp.failed && tmp.len > 0) {
            const char *brace = find_last_json_object(tmp.data);
            if (brace) sb_append(out_json, brace);
            else if (rc == -1) sb_append(out_json, "{\"ok\":false,\"error\":\"spawn failed\"}");
            else sb_append(out_json, "{\"ok\":false}");
        } else if (rc == -1) {
            sb_append(out_json, "{\"ok\":false,\"error\":\"spawn failed\"}");
        } else {
            sb_append(out_json, "{\"ok\":false}");
        }
        sb_free(&tmp);
    }
    return rc;
}

static void run_oneshot_scanner(StrBuf *out_json) {
    char script_path[MAX_PATH_LEN];
    int sn = snprintf(script_path, sizeof(script_path), "%s/src/scanner.js", g_project_dir);
    if (sn < 0 || (size_t)sn >= sizeof(script_path)) {
        if (out_json) sb_append(out_json, "{\"error\":\"script path too long\"}");
        return;
    }

    char *argv[] = { g_node_bin, script_path, NULL };
    StrBuf tmp;
    if (out_json) sb_init(&tmp, 4096);
    int rc = exec_capture(argv, NULL, 0, out_json ? &tmp : NULL, 256 * 1024);

    if (out_json) {
        if (!tmp.failed && tmp.len > 0) {
            const char *brace = find_last_json_object(tmp.data);
            if (brace) sb_append(out_json, brace);
            else if (rc == -1) sb_append(out_json, "{\"error\":\"failed to spawn scanner\"}");
            else sb_append(out_json, "{\"ok\":true,\"newlyInserted\":0,\"durationMs\":0}");
        } else if (rc == -1) {
            sb_append(out_json, "{\"error\":\"failed to spawn scanner\"}");
        } else {
            sb_append(out_json, "{\"ok\":true,\"newlyInserted\":0,\"durationMs\":0}");
        }
        sb_free(&tmp);
    }
}

/* ---------- HTTP Transport ---------- */
static void write_all(int fd, const char *data, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t w = write(fd, data + off, len - off);
        if (w <= 0) {
            if (w < 0 && errno == EINTR) continue;
            break;
        }
        off += (size_t)w;
    }
}

static const char *status_text(int status) {
    switch (status) {
        case 200: return "OK";
        case 204: return "No Content";
        case 400: return "Bad Request";
        case 401: return "Unauthorized";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 411: return "Length Required";
        case 413: return "Payload Too Large";
        case 500: return "Internal Server Error";
        case 503: return "Service Unavailable";
        default:  return "Error";
    }
}

static void send_response_cors(int fd, int status, const char *ctype, const char *body, size_t len, const char *origin, const char *extra_hdr) {
    char cors[512] = "";
    if (origin && origin[0] && is_allowed_origin(origin)) {
        snprintf(cors, sizeof(cors), "Access-Control-Allow-Origin: %s\r\nVary: Origin\r\n", origin);
    }
    char hdr[1024];
    int n = snprintf(hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %zu\r\nCache-Control: no-store\r\n"
        "%sConnection: close\r\n%s\r\n",
        status, status_text(status), ctype, len, cors, extra_hdr ? extra_hdr : "");
    if (n > 0 && (size_t)n < sizeof(hdr)) {
        write_all(fd, hdr, (size_t)n);
        if (body && len > 0) write_all(fd, body, len);
    }
}

static void send_response(int fd, int status, const char *ctype, const char *body, size_t len, const char *extra_hdr) {
    send_response_cors(fd, status, ctype, body, len, NULL, extra_hdr);
}

static bool header_get(const char *headers, size_t headers_len, const char *name, char *out, size_t outcap) {
    if (!out || outcap == 0) return false;
    out[0] = '\0';
    if (!headers || !name || headers_len == 0) return false;

    size_t nlen = strlen(name);
    const char *end = headers + headers_len;
    const char *line = memchr(headers, '\n', headers_len);
    if (!line) return false;
    line++; /* skip request line */

    while (line < end) {
        const char *nl = memchr(line, '\n', (size_t)(end - line));
        const char *lend = nl ? nl : end;
        size_t llen = (size_t)(lend - line);
        if (llen > 0 && line[llen - 1] == '\r') llen--;
        if (llen == 0) break;

        if (llen > nlen && line[nlen] == ':' && strncasecmp(line, name, nlen) == 0) {
            const char *v = line + nlen + 1;
            const char *ve = line + llen;
            while (v < ve && (*v == ' ' || *v == '\t')) v++;
            while (ve > v && (ve[-1] == ' ' || ve[-1] == '\t')) ve--;
            size_t vlen = (size_t)(ve - v);
            if (vlen >= outcap) vlen = outcap - 1;
            if (vlen > 0) memcpy(out, v, vlen);
            out[vlen] = '\0';
            return true;
        }
        if (!nl) break;
        line = nl + 1;
    }
    return false;
}

static bool parse_content_length(const char *headers, size_t headers_len, bool *found, size_t *out_len) {
    *found = false;
    *out_len = 0;
    const char *end = headers + headers_len;
    const char *line = memchr(headers, '\n', headers_len);
    if (!line) return true;
    line++;

    while (line < end) {
        const char *nl = memchr(line, '\n', (size_t)(end - line));
        const char *lend = nl ? nl : end;
        size_t llen = (size_t)(lend - line);
        if (llen > 0 && line[llen - 1] == '\r') llen--;
        if (llen == 0) break;

        if (llen > 15 && line[14] == ':' && strncasecmp(line, "Content-Length", 14) == 0) {
            const char *v = line + 15;
            const char *ve = line + llen;
            while (v < ve && (*v == ' ' || *v == '\t')) v++;
            while (ve > v && (ve[-1] == ' ' || ve[-1] == '\t')) ve--;
            if (v == ve) return false;
            size_t val = 0;
            for (const char *p = v; p < ve; p++) {
                if (*p < '0' || *p > '9') return false;
                size_t d = (size_t)(*p - '0');
                if (val > (SIZE_MAX - d) / 10) return false;
                val = val * 10 + d;
            }
            if (*found && val != *out_len) return false;
            *found = true;
            *out_len = val;
        }
        if (!nl) break;
        line = nl + 1;
    }
    return true;
}

static const char *mime_for(const char *path) {
    const char *dot = strrchr(path, '.');
    if (!dot) return "application/octet-stream";
    if (strcmp(dot, ".html") == 0) return "text/html; charset=utf-8";
    if (strcmp(dot, ".css") == 0) return "text/css; charset=utf-8";
    if (strcmp(dot, ".js") == 0) return "application/javascript; charset=utf-8";
    if (strcmp(dot, ".webmanifest") == 0) return "application/manifest+json";
    if (strcmp(dot, ".json") == 0) return "application/json; charset=utf-8";
    if (strcmp(dot, ".svg") == 0) return "image/svg+xml";
    return "application/octet-stream";
}

static void serve_static(int fd, const char *req_path) {
    char decoded[MAX_PATH_LEN];
    if (!url_decode(req_path, strlen(req_path), decoded, sizeof(decoded), true)) {
        send_response(fd, 400, "text/plain", "Bad Request", 11, NULL);
        return;
    }
    for (const unsigned char *p = (const unsigned char *)decoded; *p; p++) {
        if (*p < 0x20 || *p == 0x7F) {
            send_response(fd, 400, "text/plain", "Bad Request", 11, NULL);
            return;
        }
    }

    const char *rel = (strcmp(decoded, "/") == 0) ? "index.html" : (decoded[0] == '/' ? decoded + 1 : decoded);
    if (!rel[0] || strstr(rel, "..")) {
        send_response(fd, 404, "text/plain", "Not Found", 9, NULL);
        return;
    }

    char full[MAX_PATH_LEN];
    int fn = snprintf(full, sizeof(full), "%s/%s", g_public_dir, rel);
    if (fn < 0 || (size_t)fn >= sizeof(full)) {
        send_response(fd, 404, "text/plain", "Not Found", 9, NULL);
        return;
    }

    char real_pub[PATH_MAX];
    char real_file[PATH_MAX];
    if (!realpath(g_public_dir, real_pub) || !realpath(full, real_file)) {
        send_response(fd, 404, "text/plain", "Not Found", 9, NULL);
        return;
    }

    size_t pub_len = strlen(real_pub);
    if (pub_len == 0 || strncmp(real_file, real_pub, pub_len) != 0 || real_file[pub_len] != '/') {
        send_response(fd, 404, "text/plain", "Not Found", 9, NULL);
        return;
    }

    struct stat st;
    if (stat(real_file, &st) != 0 || !S_ISREG(st.st_mode)) {
        send_response(fd, 404, "text/plain", "Not Found", 9, NULL);
        return;
    }

    int f = open(real_file, O_RDONLY);
    if (f < 0) {
        send_response(fd, 404, "text/plain", "Not Found", 9, NULL);
        return;
    }

    char hdr[512];
    int hn = snprintf(hdr, sizeof(hdr),
        "HTTP/1.1 200 OK\r\nContent-Type: %s\r\nContent-Length: %lld\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        mime_for(real_file), (long long)st.st_size);
    if (hn > 0 && (size_t)hn < sizeof(hdr)) {
        write_all(fd, hdr, (size_t)hn);
        char chunk[4096];
        for (;;) {
            ssize_t r = read(f, chunk, sizeof(chunk));
            if (r > 0) write_all(fd, chunk, (size_t)r);
            else if (r < 0 && errno == EINTR) continue;
            else break;
        }
    }
    close(f);
}

static void handle_client(int fd) {
    struct timeval rcv_tv = { .tv_sec = 5, .tv_usec = 0 };
    struct timeval snd_tv = { .tv_sec = 30, .tv_usec = 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &rcv_tv, sizeof(rcv_tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &snd_tv, sizeof(snd_tv));

    char req[MAX_REQ_SIZE];
    size_t total = 0, header_end = 0, content_len = 0;
    bool has_cl = false;

    while (total < sizeof(req) - 1) {
        ssize_t n = read(fd, req + total, sizeof(req) - 1 - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        total += (size_t)n;
        req[total] = '\0';
        if (!header_end) {
            char *sep = strstr(req, "\r\n\r\n");
            if (sep) {
                header_end = (size_t)(sep - req) + 4;
                if (!parse_content_length(req, header_end, &has_cl, &content_len)) {
                    send_response(fd, 400, "application/json", "{\"error\":\"Invalid Content-Length\"}", 34, NULL);
                    return;
                }
                char te_hdr[128] = "";
                if (!has_cl && header_get(req, header_end, "Transfer-Encoding", te_hdr, sizeof(te_hdr)) && strcasestr(te_hdr, "chunked")) {
                    send_response(fd, 411, "application/json", "{\"error\":\"Content-Length required\"}", 35, NULL);
                    return;
                }
                if (has_cl && (content_len > MAX_BODY_SIZE || header_end + content_len > sizeof(req) - 1)) {
                    send_response(fd, 413, "application/json", "{\"error\":\"Payload Too Large\"}", 29, NULL);
                    return;
                }
            }
        }
        if (header_end && (!has_cl || total >= header_end + content_len)) break;
    }

    if (total == 0) return;
    if (!header_end) {
        send_response(fd, total >= sizeof(req) - 1 ? 413 : 400, "application/json",
            total >= sizeof(req) - 1 ? "{\"error\":\"Payload Too Large\"}" : "{\"error\":\"Bad Request\"}",
            total >= sizeof(req) - 1 ? 29 : 23, NULL);
        return;
    }

    char method[16] = "", target[1024] = "";
    if (sscanf(req, "%15s %1023s", method, target) != 2) {
        send_response(fd, 400, "application/json", "{\"error\":\"Bad Request\"}", 23, NULL);
        return;
    }

    char origin[512] = "";
    header_get(req, header_end, "Origin", origin, sizeof(origin));

    if (strcmp(method, "OPTIONS") == 0) {
        if (origin[0] && !is_allowed_origin(origin)) {
            send_response(fd, 403, "application/json", "{\"error\":\"Forbidden\"}", 21, NULL);
            return;
        }
        send_response_cors(fd, 204, "text/plain", "", 0, origin,
            "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Authorization\r\n");
        return;
    }

    char path[512] = "", query[512] = "";
    char *qmark = strchr(target, '?');
    if (qmark) {
        size_t plen = (size_t)(qmark - target);
        if (plen >= sizeof(path)) plen = sizeof(path) - 1;
        memcpy(path, target, plen);
        path[plen] = '\0';
        safe_strcpy(query, sizeof(query), qmark + 1);
    } else {
        safe_strcpy(path, sizeof(path), target);
    }

    if (strncmp(path, "/api/", 5) != 0) {
        serve_static(fd, path);
        return;
    }

    if (strcmp(method, "POST") == 0 && origin[0] && !is_allowed_origin(origin)) {
        send_response(fd, 403, "application/json", "{\"error\":\"Forbidden\"}", 21, NULL);
        return;
    }

    if (g_auth_token[0]) {
        char qtok[256] = "";
        char auth_hdr[512] = "";
        char bearer[300];
        query_get(query, "token", qtok, sizeof(qtok));
        header_get(req, header_end, "Authorization", auth_hdr, sizeof(auth_hdr));
        snprintf(bearer, sizeof(bearer), "Bearer %s", g_auth_token);
        if (!consttime_eq(auth_hdr, bearer) && !consttime_eq(qtok, g_auth_token)) {
            send_response_cors(fd, 401, "application/json", "{\"error\":\"Unauthorized\"}", 24, origin, NULL);
            return;
        }
    }

    size_t blen = (total > header_end) ? (total - header_end) : 0;
    if (has_cl && content_len < blen) blen = content_len;
    char *body = req + header_end;
    body[blen] = '\0';

    StrBuf sb;
    sb_init(&sb, 1024);
    if (sb.failed) {
        send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
        return;
    }

    bool is_get = (strcmp(method, "GET") == 0 || strcmp(method, "HEAD") == 0);
    bool is_post = (strcmp(method, "POST") == 0);

    if (strcmp(path, "/api/health") == 0) {
        if (!is_get) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: GET, HEAD, OPTIONS\r\n");
        } else {
            sb_append(&sb, "{\"ok\":true,\"engine\":\"c-native\"}");
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/network") == 0) {
        if (!is_get) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: GET, HEAD, OPTIONS\r\n");
        } else {
            append_network_json(&sb);
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/scan") == 0) {
        if (!is_post) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: POST, OPTIONS\r\n");
        } else {
            run_oneshot_scanner(&sb);
            run_oneshot_quotas("fetch", NULL, NULL, NULL, 0, NULL);
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/quotas/refresh") == 0) {
        if (!is_post) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: POST, OPTIONS\r\n");
        } else {
            run_oneshot_quotas("fetch", NULL, NULL, NULL, 0, &sb);
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/quotas/connect") == 0) {
        if (!is_post) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: POST, OPTIONS\r\n");
        } else {
            int qrc = run_oneshot_quotas("connect", "-", NULL, body, blen, &sb);
            int status = 200;
            if (qrc != 0 && sb.data && (strstr(sb.data, "invalid provider") || strstr(sb.data, "invalid json") || strstr(sb.data, "invalid connType"))) {
                status = 400;
            }
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, status, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/auth/start") == 0) {
        if (!is_post) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: POST, OPTIONS\r\n");
        } else {
            char prov[64] = "";
            query_get(query, "provider", prov, sizeof(prov));
            if (!prov[0]) json_find_str(body, "provider", prov, sizeof(prov));
            if (!is_valid_oauth_provider(prov)) {
                static const char err[] = "{\"ok\":false,\"error\":\"invalid provider\"}";
                send_response_cors(fd, 400, "application/json; charset=utf-8", err, sizeof(err) - 1, origin, NULL);
                sb_free(&sb);
                return;
            }
            run_oneshot_quotas("auth-start", prov, NULL, NULL, 0, &sb);
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/auth/submit") == 0) {
        if (!is_post) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: POST, OPTIONS\r\n");
        } else {
            char prov[64] = "";
            char code[4096] = "";
            query_get(query, "provider", prov, sizeof(prov));
            if (!prov[0]) json_find_str(body, "provider", prov, sizeof(prov));
            if (!is_valid_oauth_provider(prov)) {
                static const char err[] = "{\"ok\":false,\"error\":\"invalid provider\"}";
                send_response_cors(fd, 400, "application/json; charset=utf-8", err, sizeof(err) - 1, origin, NULL);
                sb_free(&sb);
                return;
            }
            json_find_str(body, "code", code, sizeof(code));
            char *code_param = strstr(code, "?code=");
            if (!code_param) code_param = strstr(code, "&code=");
            if (code_param) {
                code_param += 6;
            } else if (strncmp(code, "code=", 5) == 0) {
                code_param = code + 5;
            }
            if (code_param) {
                size_t raw_len = strcspn(code_param, "&#");
                char decoded[4096];
                if (!url_decode(code_param, raw_len, decoded, sizeof(decoded), true)) {
                    static const char cerr[] = "{\"ok\":false,\"error\":\"invalid code\"}";
                    send_response_cors(fd, 400, "application/json; charset=utf-8", cerr, sizeof(cerr) - 1, origin, NULL);
                    sb_free(&sb);
                    return;
                }
                safe_strcpy(code, sizeof(code), decoded);
            }
            run_oneshot_quotas("auth-submit", prov, code, NULL, 0, &sb);
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    } else if (strcmp(path, "/api/settings") == 0 && is_post) {
        int status = handle_save_settings(body, &sb);
        if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
        else send_response_cors(fd, status, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
    } else if (strcmp(path, "/api/export") == 0) {
        if (!is_get) {
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, "Allow: GET, HEAD, OPTIONS\r\n");
            sb_free(&sb);
            return;
        }
        char fmt[16] = "";
        query_get(query, "format", fmt, sizeof(fmt));
        bool is_json = (strcmp(fmt, "json") == 0);
        sqlite3 *db = db_open(false);
        if (is_json) {
            sb_append(&sb, "[");
            if (db) {
                sqlite3_stmt *st = NULL;
                if (sqlite3_prepare_v2(db,
                    "SELECT day, COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(cached_input_tokens),0), "
                    "COALESCE(SUM(cache_write_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(reasoning_tokens),0), "
                    "COALESCE(SUM(total_tokens),0), COALESCE(SUM(cost_usd),0), COALESCE(SUM(cache_savings_usd),0) "
                    "FROM events GROUP BY day ORDER BY day ASC", -1, &st, NULL) == SQLITE_OK) {
                    bool first = true;
                    while (sqlite3_step(st) == SQLITE_ROW) {
                        if (!first) sb_append_n(&sb, ",", 1);
                        first = false;
                        const char *day = (const char *)sqlite3_column_text(st, 0);
                        sb_append(&sb, "{\"bucket\":"); sb_json_str(&sb, day ? day : "");
                        sb_printf(&sb,
                            ",\"requests\":%lld,\"inputTokens\":%lld,\"cachedInputTokens\":%lld,"
                            "\"cacheWriteTokens\":%lld,\"outputTokens\":%lld,\"reasoningTokens\":%lld,"
                            "\"totalTokens\":%lld,\"costUsd\":%.6f,\"cacheSavingsUsd\":%.6f}",
                            (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2),
                            (long long)sqlite3_column_int64(st, 3), (long long)sqlite3_column_int64(st, 4),
                            (long long)sqlite3_column_int64(st, 5), (long long)sqlite3_column_int64(st, 6),
                            (long long)sqlite3_column_int64(st, 7),
                            sqlite3_column_double(st, 8), sqlite3_column_double(st, 9));
                    }
                }
                sqlite3_finalize(st);
                sqlite3_close(db);
            }
            sb_append(&sb, "]");
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin,
                "Content-Disposition: attachment; filename=\"ai-usage-daily.json\"\r\n");
        } else {
            sb_append(&sb, "day,requests,input_tokens,cached_input_tokens,cache_write_tokens,output_tokens,reasoning_tokens,total_tokens,cost_usd,cache_savings_usd\n");
            if (db) {
                sqlite3_stmt *st = NULL;
                if (sqlite3_prepare_v2(db,
                    "SELECT day, COUNT(*), COALESCE(SUM(input_tokens),0), COALESCE(SUM(cached_input_tokens),0), "
                    "COALESCE(SUM(cache_write_tokens),0), COALESCE(SUM(output_tokens),0), COALESCE(SUM(reasoning_tokens),0), "
                    "COALESCE(SUM(total_tokens),0), COALESCE(SUM(cost_usd),0), COALESCE(SUM(cache_savings_usd),0) "
                    "FROM events GROUP BY day ORDER BY day ASC", -1, &st, NULL) == SQLITE_OK) {
                    while (sqlite3_step(st) == SQLITE_ROW) {
                        const char *day = (const char *)sqlite3_column_text(st, 0);
                        sb_printf(&sb, "%s,%lld,%lld,%lld,%lld,%lld,%lld,%lld,%.6f,%.6f\n",
                            day ? day : "",
                            (long long)sqlite3_column_int64(st, 1), (long long)sqlite3_column_int64(st, 2),
                            (long long)sqlite3_column_int64(st, 3), (long long)sqlite3_column_int64(st, 4),
                            (long long)sqlite3_column_int64(st, 5), (long long)sqlite3_column_int64(st, 6),
                            (long long)sqlite3_column_int64(st, 7),
                            sqlite3_column_double(st, 8), sqlite3_column_double(st, 9));
                    }
                }
                sqlite3_finalize(st);
                sqlite3_close(db);
            }
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "text/csv; charset=utf-8", sb.data, sb.len, origin,
                "Content-Disposition: attachment; filename=\"ai-usage-daily.csv\"\r\n");
        }
    } else {
        bool is_known_get = (
            strcmp(path, "/api/overview") == 0 ||
            strcmp(path, "/api/limits") == 0 ||
            strcmp(path, "/api/heatmap") == 0 ||
            strcmp(path, "/api/hourly-matrix") == 0 ||
            strcmp(path, "/api/insights") == 0 ||
            strcmp(path, "/api/sources") == 0 ||
            strcmp(path, "/api/settings") == 0
        );
        if (!is_known_get) {
            sb_append(&sb, "{\"error\":\"Not Found\"}");
            send_response_cors(fd, 404, "application/json", sb.data, sb.len, origin, NULL);
            sb_free(&sb);
            return;
        }
        if (!is_get) {
            const char *allow = (strcmp(path, "/api/settings") == 0)
                ? "Allow: GET, HEAD, POST, OPTIONS\r\n"
                : "Allow: GET, HEAD, OPTIONS\r\n";
            send_response_cors(fd, 405, "application/json", "{\"error\":\"Method Not Allowed\"}", 30, origin, allow);
            sb_free(&sb);
            return;
        }
        sqlite3 *db = db_open(false);
        if (!db) {
            send_response_cors(fd, 500, "application/json", "{\"error\":\"Database unavailable\"}", 32, origin, NULL);
        } else {
            if (strcmp(path, "/api/overview") == 0) handle_overview(db, query, &sb);
            else if (strcmp(path, "/api/limits") == 0) handle_limits(db, &sb);
            else if (strcmp(path, "/api/heatmap") == 0) handle_heatmap(db, query, &sb);
            else if (strcmp(path, "/api/hourly-matrix") == 0) handle_hourly_matrix(db, query, &sb);
            else if (strcmp(path, "/api/insights") == 0) handle_insights(db, &sb);
            else if (strcmp(path, "/api/sources") == 0) handle_sources(db, &sb);
            else if (strcmp(path, "/api/settings") == 0) {
                AppSettings s;
                db_load_settings(db, &s);
                append_settings_json(&sb, &s);
            }
            sqlite3_close(db);
            if (sb.failed) send_response_cors(fd, 500, "application/json", "{\"error\":\"Internal Server Error\"}", 33, origin, NULL);
            else send_response_cors(fd, 200, "application/json; charset=utf-8", sb.data, sb.len, origin, NULL);
        }
    }
    sb_free(&sb);
}

static void load_cached_ts_dns(void) {
    char p[MAX_PATH_LEN];
    int pn = snprintf(p, sizeof(p), "%s/data/.ts_dns", g_project_dir);
    if (pn < 0 || (size_t)pn >= sizeof(p)) return;
    FILE *fp = fopen(p, "r");
    if (fp) {
        if (fgets(g_ts_dns, sizeof(g_ts_dns), fp)) {
            size_t l = strlen(g_ts_dns);
            while (l > 0 && (g_ts_dns[l - 1] == '\n' || g_ts_dns[l - 1] == '\r')) g_ts_dns[--l] = '\0';
        }
        fclose(fp);
    }
}

static void save_cached_ts_dns(void) {
    char dir_path[MAX_PATH_LEN];
    int dn = snprintf(dir_path, sizeof(dir_path), "%s/data", g_project_dir);
    if (dn > 0 && (size_t)dn < sizeof(dir_path)) {
        mkdir(dir_path, 0755);
    }
    char tmp_path[MAX_PATH_LEN];
    char final_path[MAX_PATH_LEN];
    int tn = snprintf(tmp_path, sizeof(tmp_path), "%s/data/.ts_dns.%d.tmp", g_project_dir, (int)getpid());
    int fn = snprintf(final_path, sizeof(final_path), "%s/data/.ts_dns", g_project_dir);
    if (tn < 0 || (size_t)tn >= sizeof(tmp_path) || fn < 0 || (size_t)fn >= sizeof(final_path)) return;
    FILE *fp = fopen(tmp_path, "w");
    if (!fp) return;
    bool ok = (fprintf(fp, "%s\n", g_ts_dns) > 0 && fflush(fp) == 0);
    if (fclose(fp) != 0) ok = false;
    if (ok) {
        if (rename(tmp_path, final_path) != 0) unlink(tmp_path);
    } else {
        unlink(tmp_path);
    }
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);

    const char *mode = (argc >= 2) ? argv[1] : "--serve";
    const char *raw_port = (argc >= 3 && argv[2][0]) ? argv[2] : getenv("PORT");
    if (raw_port && raw_port[0]) {
        char *endp = NULL;
        errno = 0;
        long p = strtol(raw_port, &endp, 10);
        if (errno == 0 && endp != raw_port && *endp == '\0' && p >= 1 && p <= 65535) {
            g_port = (int)p;
        }
    }
    if (argc >= 4 && argv[3][0]) safe_strcpy(g_host, sizeof(g_host), argv[3]);
    else {
        const char *env_host = getenv("HOST");
        if (env_host && env_host[0]) safe_strcpy(g_host, sizeof(g_host), env_host);
    }

    const char *env_tok = getenv("AI_USAGE_TOKEN");
    if (env_tok && env_tok[0]) safe_strcpy(g_auth_token, sizeof(g_auth_token), env_tok);

    if (!getcwd(g_project_dir, sizeof(g_project_dir))) safe_strcpy(g_project_dir, sizeof(g_project_dir), ".");
    const char *env_db = getenv("AI_USAGE_DB");
    if (env_db && env_db[0]) safe_strcpy(g_db_path, sizeof(g_db_path), env_db);
    else snprintf(g_db_path, sizeof(g_db_path), "%s/data/usage.sqlite", g_project_dir);
    snprintf(g_public_dir, sizeof(g_public_dir), "%s/public", g_project_dir);

    const char *env_node = getenv("NODE_BIN");
    safe_strcpy(g_node_bin, sizeof(g_node_bin), (env_node && env_node[0]) ? env_node : "node");

    if (strcmp(mode, "--init") == 0) {
        detect_tailscale_dns_once();
        save_cached_ts_dns();
        run_oneshot_scanner(NULL);
        run_oneshot_quotas("fetch", NULL, NULL, NULL, 0, NULL);

        AppSettings s;
        default_settings(&s);
        sqlite3 *db = db_open(false);
        if (db) {
            db_load_settings(db, &s);
            sqlite3_close(db);
        }
        write_scan_interval_file(s.scanIntervalSec);

        char ts_ip[64], lan_ip[64];
        get_ips(ts_ip, sizeof(ts_ip), lan_ip, sizeof(lan_ip));
        fprintf(stderr, "[TokenPulse C-Daemon] Listening on http://%s:%d\n", g_host, g_port);
        fprintf(stderr, "  Local:     http://127.0.0.1:%d\n", g_port);
        if (is_loopback_host(g_host)) {
            fprintf(stderr, "  Network:   localhost only (set HOST=0.0.0.0 or pass --lan to expose on LAN/Tailscale)\n");
        } else {
            if (ts_ip[0]) fprintf(stderr, "  Tailscale: http://%s:%d\n", ts_ip, g_port);
            if (g_ts_dns[0]) fprintf(stderr, "  MagicDNS:  http://%s:%d\n", g_ts_dns, g_port);
            if (lan_ip[0]) fprintf(stderr, "  LAN:       http://%s:%d\n", lan_ip, g_port);
        }
        fflush(stderr);
        return 0;
    }

    if (strcmp(mode, "--scan") == 0) {
        run_oneshot_scanner(NULL);
        run_oneshot_quotas("fetch", NULL, NULL, NULL, 0, NULL);
        return 0;
    }

    load_cached_ts_dns();
    handle_client(10);
    close(10);
    return 0;
}
