/*
 * TokenPulse Ultra-Light macOS Menu Bar App (Objective-C + POSIX Socket)
 * Releases all unused malloc pages across all zones and syncs language/currency from server.
 */
#import <AppKit/AppKit.h>
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <mach/mach.h>
#include <malloc/malloc.h>
#include <math.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

static int g_port = 4848;
static char g_auth_token[512];

static void release_all_malloc_zones(void) {
    vm_address_t *zones = NULL;
    unsigned int count = 0;
    if (malloc_get_all_zones(MACH_PORT_NULL, NULL, &zones, &count) == KERN_SUCCESS && zones) {
        for (unsigned int i = 0; i < count; i++) {
            malloc_zone_pressure_relief((malloc_zone_t *)zones[i], 0);
        }
    } else {
        malloc_zone_pressure_relief(NULL, 0);
    }
}

static bool http_req(const char *method, const char *path, int timeout_sec, char *out, size_t out_cap, int *out_http_status) {
    if (out_http_status) *out_http_status = 0;
    if (!out || out_cap < 2) return false;
    out[0] = '\0';
    if (!method || !path) return false;
    if (timeout_sec <= 0) timeout_sec = 3;

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return false;

    struct timeval tv = { .tv_sec = timeout_sec, .tv_usec = 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)g_port);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        return false;
    }

    char req[1024];
    int rn;
    if (g_auth_token[0]) {
        rn = snprintf(req, sizeof(req),
            "%s %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nAuthorization: Bearer %s\r\nConnection: close\r\n\r\n",
            method, path, g_port, g_auth_token);
    } else {
        rn = snprintf(req, sizeof(req),
            "%s %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\n\r\n",
            method, path, g_port);
    }
    if (rn < 0 || (size_t)rn >= sizeof(req)) {
        close(fd);
        return false;
    }

    size_t req_len = (size_t)rn;
    size_t sent = 0;
    while (sent < req_len) {
        ssize_t n = write(fd, req + sent, req_len - sent);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return false;
        }
        if (n == 0) {
            close(fd);
            return false;
        }
        sent += (size_t)n;
    }

    bool read_err = false;
    size_t total = 0;
    while (total + 1 < out_cap) {
        ssize_t n = read(fd, out + total, out_cap - 1 - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            read_err = true;
            break;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    out[total] = '\0';
    close(fd);

    if (read_err && total == 0) return false;

    int status = 0;
    if (sscanf(out, "HTTP/%*d.%*d %d", &status) == 1) {
        if (out_http_status) *out_http_status = status;
    } else {
        return false;
    }

    char *header_end = strstr(out, "\r\n\r\n");
    if (!header_end || status != 200) {
        return false;
    }

    size_t header_len = (size_t)((header_end + 4) - out);
    size_t body_len = total - header_len;

    long content_length = -1;
    const char *hp = out;
    while (hp < header_end) {
        const char *line_end = strstr(hp, "\r\n");
        if (!line_end || line_end > header_end) line_end = header_end;
        if ((size_t)(line_end - hp) >= 15 && strncasecmp(hp, "Content-Length:", 15) == 0) {
            const char *vp = hp + 15;
            while (vp < line_end && (*vp == ' ' || *vp == '\t')) vp++;
            char *endp = NULL;
            long cl = strtol(vp, &endp, 10);
            if (endp != vp && cl >= 0) {
                content_length = cl;
            }
            break;
        }
        hp = (line_end < header_end) ? (line_end + 2) : header_end;
    }

    if (content_length >= 0) {
        if (body_len < (size_t)content_length) {
            return false;
        }
        body_len = (size_t)content_length;
    } else if (read_err) {
        return false;
    }

    char *body = header_end + 4;
    memmove(out, body, body_len);
    out[body_len] = '\0';
    return true;
}

static const char *skip_ws(const char *p, const char *end) {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    return p;
}

static const char *skip_json_string(const char *p, const char *end) {
    if (!p || p >= end || *p != '"') return NULL;
    p++;
    while (p < end) {
        char c = *p++;
        if (c == '\\') {
            if (p >= end) return NULL;
            p++;
        } else if (c == '"') {
            return p;
        }
    }
    return NULL;
}

static const char *skip_json_value(const char *p, const char *end) {
    p = skip_ws(p, end);
    if (p >= end) return NULL;
    char c = *p;
    if (c == '"') {
        return skip_json_string(p, end);
    }
    if (c == '{' || c == '[') {
        char open_ch = c;
        char close_ch = (c == '{') ? '}' : ']';
        int depth = 1;
        p++;
        while (p < end && depth > 0) {
            if (*p == '"') {
                p = skip_json_string(p, end);
                if (!p) return NULL;
                continue;
            }
            if (*p == open_ch) depth++;
            else if (*p == close_ch) depth--;
            p++;
        }
        return (depth == 0) ? p : NULL;
    }
    while (p < end) {
        c = *p;
        if (c == ',' || c == '}' || c == ']' || c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            break;
        }
        p++;
    }
    return p;
}

static const char *find_obj_end(const char *obj_start) {
    if (!obj_start) return NULL;
    const char *p = obj_start;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
    if (*p != '{') return NULL;

    int depth = 0;
    bool in_str = false;
    bool esc = false;
    while (*p) {
        char c = *p++;
        if (in_str) {
            if (esc) {
                esc = false;
            } else if (c == '\\') {
                esc = true;
            } else if (c == '"') {
                in_str = false;
            }
        } else {
            if (c == '"') {
                in_str = true;
            } else if (c == '{') {
                depth++;
            } else if (c == '}') {
                depth--;
                if (depth == 0) return p;
            }
        }
    }
    return NULL;
}

static const char *j_find_key_in_range(const char *start, const char *end, const char *key) {
    if (!start || !end || start >= end || !key) return NULL;
    const char *p = skip_ws(start, end);
    if (p >= end || *p != '{') return NULL;
    p++;

    size_t klen = strlen(key);
    while (p < end) {
        p = skip_ws(p, end);
        if (p >= end || *p == '}') return NULL;
        if (*p != '"') return NULL;

        const char *kstart = p + 1;
        const char *after_key = skip_json_string(p, end);
        if (!after_key) return NULL;
        const char *kend = after_key - 1;

        p = skip_ws(after_key, end);
        if (p >= end || *p != ':') return NULL;
        p = skip_ws(p + 1, end);
        if (p >= end) return NULL;

        if ((size_t)(kend - kstart) == klen && memcmp(kstart, key, klen) == 0) {
            return p;
        }

        p = skip_json_value(p, end);
        if (!p) return NULL;
        p = skip_ws(p, end);
        if (p >= end) return NULL;
        if (*p == ',') {
            p++;
            continue;
        }
        return NULL;
    }
    return NULL;
}

static bool j_num_range(const char *start, const char *end, const char *key, double *out) {
    if (!out) return false;
    const char *vp = j_find_key_in_range(start, end, key);
    if (!vp || vp >= end) return false;
    if (!((*vp >= '0' && *vp <= '9') || *vp == '-')) return false;

    char numbuf[64];
    size_t i = 0;
    while (vp + i < end && i + 1 < sizeof(numbuf)) {
        char c = vp[i];
        if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') {
            numbuf[i++] = c;
        } else {
            break;
        }
    }
    numbuf[i] = '\0';

    char *ep = NULL;
    double val = strtod(numbuf, &ep);
    if (ep == numbuf || !isfinite(val)) return false;
    *out = val;
    return true;
}

static bool j_emit_utf8(unsigned cp, char *out, size_t cap, size_t *idx) {
    if (!out || cap == 0 || cp == 0) return false;
    if (cp <= 0x7F) {
        if (*idx + 1 < cap) { out[(*idx)++] = (char)cp; return true; }
    } else if (cp <= 0x7FF) {
        if (*idx + 2 < cap) {
            out[(*idx)++] = (char)(0xC0 | (cp >> 6));
            out[(*idx)++] = (char)(0x80 | (cp & 0x3F));
            return true;
        }
    } else if (cp <= 0xFFFF) {
        if (*idx + 3 < cap) {
            out[(*idx)++] = (char)(0xE0 | (cp >> 12));
            out[(*idx)++] = (char)(0x80 | ((cp >> 6) & 0x3F));
            out[(*idx)++] = (char)(0x80 | (cp & 0x3F));
            return true;
        }
    } else if (cp <= 0x10FFFF) {
        if (*idx + 4 < cap) {
            out[(*idx)++] = (char)(0xF0 | (cp >> 18));
            out[(*idx)++] = (char)(0x80 | ((cp >> 12) & 0x3F));
            out[(*idx)++] = (char)(0x80 | ((cp >> 6) & 0x3F));
            out[(*idx)++] = (char)(0x80 | (cp & 0x3F));
            return true;
        }
    }
    return false;
}

static bool j_parse_hex4(const char *p, const char *end, unsigned *out) {
    if (p + 4 > end) return false;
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

static bool j_str_range(const char *start, const char *end, const char *key, char *out, size_t cap) {
    if (!out || cap == 0) return false;
    const char *vp = j_find_key_in_range(start, end, key);
    if (!vp || vp >= end || *vp != '"') return false;
    vp++;

    size_t i = 0;
    while (vp < end && *vp != '"') {
        char c = *vp++;
        if (c == '\\') {
            if (vp >= end) break;
            char e = *vp++;
            char decoded = 0;
            switch (e) {
                case '"':  decoded = '"';  break;
                case '\\': decoded = '\\'; break;
                case '/':  decoded = '/';  break;
                case 'b':  decoded = '\b'; break;
                case 'f':  decoded = '\f'; break;
                case 'n':  decoded = '\n'; break;
                case 'r':  decoded = '\r'; break;
                case 't':  decoded = '\t'; break;
                case 'u': {
                    unsigned cp = 0;
                    if (!j_parse_hex4(vp, end, &cp)) return false;
                    vp += 4;
                    if (cp >= 0xD800 && cp <= 0xDBFF && vp + 6 <= end && vp[0] == '\\' && vp[1] == 'u') {
                        unsigned low = 0;
                        if (j_parse_hex4(vp + 2, end, &low) && low >= 0xDC00 && low <= 0xDFFF) {
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                            vp += 6;
                        }
                    }
                    j_emit_utf8(cp, out, cap, &i);
                    continue;
                }
                default:
                    continue;
            }
            if (i + 1 < cap) out[i++] = decoded;
        } else {
            if (i + 1 < cap) out[i++] = c;
        }
    }
    if (vp >= end || *vp != '"') return false;
    out[i] = '\0';
    return true;
}

typedef struct {
    BOOL hasData;
    BOOL isOffline;
    BOOL isUnauthorized;
    BOOL ja;
    BOOL isJpy;
    double rate;
    double t5, p5;
    double ct, tt, pt;
    double c7, p7;
    double cm, pm;
    double ca, ta;
    char mobileUrl[256];
} TPSnapshot;

static void fmt_cost(double usd, bool jpy, double rate, char *buf, size_t cap) {
    if (jpy) snprintf(buf, cap, "¥%.0f", usd * rate);
    else if (usd >= 100.0) snprintf(buf, cap, "$%.1f", usd);
    else if (usd >= 1.0) snprintf(buf, cap, "$%.2f", usd);
    else snprintf(buf, cap, "$%.3f", usd);
}

static void fmt_tok(double n, char *buf, size_t cap) {
    if (n >= 1e9) snprintf(buf, cap, "%.2fB", n / 1e9);
    else if (n >= 1e6) snprintf(buf, cap, "%.1fM", n / 1e6);
    else if (n >= 1e3) snprintf(buf, cap, "%.1fK", n / 1e3);
    else snprintf(buf, cap, "%.0f", n);
}

@interface TokenPulseDelegate : NSObject <NSApplicationDelegate, NSMenuDelegate>
@property (strong) NSStatusItem *item;
@property (strong) NSMenu *menu;
@end

@implementation TokenPulseDelegate {
    BOOL _hasData;
    BOOL _isOffline;
    BOOL _isUnauthorized;
    BOOL _ja;
    BOOL _isJpy;
    double _rate;
    double _t5;
    double _p5;
    double _ct;
    double _tt;
    double _pt;
    double _c7;
    double _p7;
    double _cm;
    double _pm;
    double _ca;
    double _ta;
    char _mobileUrl[256];
    BOOL _menuIsOpen;
    BOOL _scanning;
    BOOL _refreshing;
}

- (void)applicationDidFinishLaunching:(NSNotification *)n {
    (void)n;
    const char *ep = getenv("PORT");
    if (ep && ep[0]) {
        char *endp = NULL;
        long p = strtol(ep, &endp, 10);
        if (endp != ep && *endp == '\0' && p >= 1 && p <= 65535) {
            g_port = (int)p;
        }
    }

    const char *tok = getenv("AI_USAGE_TOKEN");
    if (tok && tok[0]) {
        size_t ti = 0;
        while (tok[ti] && tok[ti] != '\r' && tok[ti] != '\n' && ti + 1 < sizeof(g_auth_token)) {
            g_auth_token[ti] = tok[ti];
            ti++;
        }
        g_auth_token[ti] = '\0';
    } else {
        g_auth_token[0] = '\0';
    }

    _hasData = NO;
    _isOffline = NO;
    _isUnauthorized = NO;
    _ja = YES;
    _isJpy = NO;
    _rate = 155.0;
    _mobileUrl[0] = '\0';
    _menuIsOpen = NO;
    _scanning = NO;
    _refreshing = NO;

    self.item = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    self.item.button.title = @"TP ...";
    self.menu = [[NSMenu alloc] initWithTitle:@"TokenPulse"];
    self.menu.delegate = self;
    self.item.menu = self.menu;

    [self refreshTitleOnly];
    [NSTimer scheduledTimerWithTimeInterval:60.0 target:self selector:@selector(refreshTitleOnly) userInfo:nil repeats:YES];
}

- (void)updateTitleFromState {
    if (_isUnauthorized) {
        self.item.button.title = @"TP auth";
    } else if (_isOffline || !_hasData) {
        self.item.button.title = @"TP off";
    } else {
        char cs[32];
        fmt_cost(_ct, _isJpy, _rate, cs, sizeof(cs));
        self.item.button.title = [NSString stringWithUTF8String:cs];
    }
}

- (void)addInfo:(NSString *)title {
    NSMenuItem *mi = [[NSMenuItem alloc] initWithTitle:title action:nil keyEquivalent:@""];
    mi.enabled = NO;
    [self.menu addItem:mi];
}

- (void)rebuildMenu {
    BOOL ja = _ja;
    [self.menu removeAllItems];

    if (_isUnauthorized) {
        [self addInfo:(ja ? @"TokenPulse (認証エラー)" : @"TokenPulse (Unauthorized)")];
    } else if (_isOffline) {
        [self addInfo:@"TokenPulse (Offline)"];
    } else if (!_hasData) {
        [self addInfo:(ja ? @"TokenPulse (読込中...)" : @"TokenPulse (Loading...)")];
    } else {
        char cbuf[32], tbuf[32], line[128];

        fmt_cost(_ct, _isJpy, _rate, cbuf, sizeof(cbuf));
        fmt_tok(_tt, tbuf, sizeof(tbuf));
        snprintf(line, sizeof(line), "%s: %s (%s)  %.0f%% left", ja ? "本日" : "Today", cbuf, tbuf, fmax(0.0, 100.0 - _pt));
        [self addInfo:[NSString stringWithUTF8String:line]];

        fmt_tok(_t5, tbuf, sizeof(tbuf));
        snprintf(line, sizeof(line), "%s: %s  %.0f%% left", ja ? "5時間窓" : "5h Session", tbuf, fmax(0.0, 100.0 - _p5));
        [self addInfo:[NSString stringWithUTF8String:line]];

        fmt_cost(_c7, _isJpy, _rate, cbuf, sizeof(cbuf));
        snprintf(line, sizeof(line), "%s: %s  %.0f%% left", ja ? "過去7日" : "Weekly", cbuf, fmax(0.0, 100.0 - _p7));
        [self addInfo:[NSString stringWithUTF8String:line]];

        fmt_cost(_cm, _isJpy, _rate, cbuf, sizeof(cbuf));
        snprintf(line, sizeof(line), "%s: %s  %.0f%% left", ja ? "今月" : "Monthly", cbuf, fmax(0.0, 100.0 - _pm));
        [self addInfo:[NSString stringWithUTF8String:line]];

        fmt_cost(_ca, _isJpy, _rate, cbuf, sizeof(cbuf));
        fmt_tok(_ta, tbuf, sizeof(tbuf));
        snprintf(line, sizeof(line), "%s: %s (%s)", ja ? "累計" : "Archive", cbuf, tbuf);
        [self addInfo:[NSString stringWithUTF8String:line]];
    }

    [self.menu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *open = [[NSMenuItem alloc] initWithTitle:(ja ? @"ダッシュボードを開く" : @"Open Dashboard") action:@selector(openDash) keyEquivalent:@"o"];
    open.target = self;
    [self.menu addItem:open];

    if (_mobileUrl[0]) {
        NSMenuItem *cp = [[NSMenuItem alloc] initWithTitle:(ja ? @"スマホ用URLをコピー" : @"Copy Tailscale URL") action:@selector(copyUrl) keyEquivalent:@"c"];
        cp.target = self;
        [self.menu addItem:cp];
    }

    NSString *scanTitle = _scanning
        ? (ja ? @"スキャン中..." : @"Scanning...")
        : (ja ? @"今すぐスキャン" : @"Scan Now");
    NSMenuItem *sc = [[NSMenuItem alloc] initWithTitle:scanTitle action:(_scanning ? nil : @selector(scanNow)) keyEquivalent:@"r"];
    sc.target = self;
    sc.enabled = !_scanning;
    [self.menu addItem:sc];

    [self.menu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *qt = [[NSMenuItem alloc] initWithTitle:(ja ? @"終了" : @"Quit") action:@selector(quitApp) keyEquivalent:@"q"];
    qt.target = self;
    [self.menu addItem:qt];
}

- (void)refreshTitleOnly {
    if (_refreshing) return;
    _refreshing = YES;

    __weak TokenPulseDelegate *weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        @autoreleasepool {
            TPSnapshot snap;
            memset(&snap, 0, sizeof(snap));
            snap.ja = YES;
            snap.rate = 155.0;

            const size_t buf_cap = 262144;
            char *buf = malloc(buf_cap);
            if (!buf) {
                snap.isOffline = YES;
            } else {
                int http_status = 0;
                bool ok = http_req("GET", "/api/limits", 3, buf, buf_cap, &http_status);
                if (!ok) {
                    if (http_status == 401) {
                        snap.isUnauthorized = YES;
                    } else {
                        snap.isOffline = YES;
                    }
                } else {
                    const char *root_end = find_obj_end(buf);
                    if (!root_end) {
                        snap.isOffline = YES;
                    } else {
                        char cur[16] = "USD";
                        char lang[16] = "ja";
                        j_str_range(buf, root_end, "currency", cur, sizeof(cur));
                        j_str_range(buf, root_end, "lang", lang, sizeof(lang));
                        j_num_range(buf, root_end, "usdToJpy", &snap.rate);
                        j_str_range(buf, root_end, "mobileUrl", snap.mobileUrl, sizeof(snap.mobileUrl));
                        snap.isJpy = (strcmp(cur, "JPY") == 0);
                        snap.ja = (strcmp(lang, "en") != 0);

                        const char *wins = j_find_key_in_range(buf, root_end, "windows");
                        const char *wins_end = find_obj_end(wins);
                        if (wins && wins_end) {
                            const char *w5 = j_find_key_in_range(wins, wins_end, "window5h");
                            const char *w5_end = find_obj_end(w5);
                            if (w5 && w5_end) {
                                j_num_range(w5, w5_end, "totalTokens", &snap.t5);
                                j_num_range(w5, w5_end, "pct", &snap.p5);
                            }

                            const char *wt = j_find_key_in_range(wins, wins_end, "today");
                            const char *wt_end = find_obj_end(wt);
                            if (wt && wt_end) {
                                j_num_range(wt, wt_end, "costUsd", &snap.ct);
                                j_num_range(wt, wt_end, "totalTokens", &snap.tt);
                                j_num_range(wt, wt_end, "pct", &snap.pt);
                            }

                            const char *w7 = j_find_key_in_range(wins, wins_end, "window7d");
                            const char *w7_end = find_obj_end(w7);
                            if (w7 && w7_end) {
                                j_num_range(w7, w7_end, "costUsd", &snap.c7);
                                j_num_range(w7, w7_end, "pct", &snap.p7);
                            }

                            const char *wm = j_find_key_in_range(wins, wins_end, "month");
                            const char *wm_end = find_obj_end(wm);
                            if (wm && wm_end) {
                                j_num_range(wm, wm_end, "costUsd", &snap.cm);
                                j_num_range(wm, wm_end, "pct", &snap.pm);
                            }

                            const char *wa = j_find_key_in_range(wins, wins_end, "allTime");
                            const char *wa_end = find_obj_end(wa);
                            if (wa && wa_end) {
                                j_num_range(wa, wa_end, "costUsd", &snap.ca);
                                j_num_range(wa, wa_end, "totalTokens", &snap.ta);
                            }
                        }

                        snap.hasData = YES;
                    }
                }
                free(buf);
            }

            dispatch_async(dispatch_get_main_queue(), ^{
                TokenPulseDelegate *strongSelf = weakSelf;
                if (!strongSelf) return;

                strongSelf->_isUnauthorized = snap.isUnauthorized;
                strongSelf->_isOffline = snap.isOffline;
                if (snap.hasData) {
                    strongSelf->_hasData = YES;
                    strongSelf->_ja = snap.ja;
                    strongSelf->_isJpy = snap.isJpy;
                    strongSelf->_rate = snap.rate;
                    strongSelf->_t5 = snap.t5;
                    strongSelf->_p5 = snap.p5;
                    strongSelf->_ct = snap.ct;
                    strongSelf->_tt = snap.tt;
                    strongSelf->_pt = snap.pt;
                    strongSelf->_c7 = snap.c7;
                    strongSelf->_p7 = snap.p7;
                    strongSelf->_cm = snap.cm;
                    strongSelf->_pm = snap.pm;
                    strongSelf->_ca = snap.ca;
                    strongSelf->_ta = snap.ta;
                    memcpy(strongSelf->_mobileUrl, snap.mobileUrl, sizeof(strongSelf->_mobileUrl));
                }

                strongSelf->_refreshing = NO;
                [strongSelf updateTitleFromState];
                if (strongSelf->_menuIsOpen) {
                    [strongSelf rebuildMenu];
                }
                release_all_malloc_zones();
            });
        }
    });
}

- (void)menuWillOpen:(NSMenu *)menu {
    (void)menu;
    _menuIsOpen = YES;
    [self rebuildMenu];
    [self refreshTitleOnly];
}

- (void)menuDidClose:(NSMenu *)menu {
    (void)menu;
    _menuIsOpen = NO;
}

- (void)openDash {
    NSString *u = [NSString stringWithFormat:@"http://127.0.0.1:%d", g_port];
    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:u]];
}

- (void)copyUrl {
    if (!_mobileUrl[0]) return;
    NSPasteboard *pb = [NSPasteboard generalPasteboard];
    [pb clearContents];
    [pb setString:[NSString stringWithUTF8String:_mobileUrl] forType:NSPasteboardTypeString];
}

- (void)scanNow {
    if (_scanning) return;
    _scanning = YES;

    __weak TokenPulseDelegate *weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        @autoreleasepool {
            const size_t buf_cap = 262144;
            char *buf = malloc(buf_cap);
            if (buf) {
                int http_status = 0;
                (void)http_req("POST", "/api/scan", 25, buf, buf_cap, &http_status);
                free(buf);
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                TokenPulseDelegate *strongSelf = weakSelf;
                if (!strongSelf) return;
                strongSelf->_scanning = NO;
                [strongSelf refreshTitleOnly];
            });
        }
    });
}

- (void)quitApp {
    [NSApp terminate:nil];
}
@end

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        TokenPulseDelegate *del = [[TokenPulseDelegate alloc] init];
        [app setDelegate:del];
        [app run];
    }
    return 0;
}
