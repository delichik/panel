package proxysecurity

import (
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	CategoryRateLimit      = "rate_limit"
	CategoryPathScan       = "path_scan"
	CategoryAuthBruteforce = "auth_bruteforce"
	CategoryErrorFlood     = "error_flood"
	CategoryForbiddenProbe = "forbidden_probe"

	ModeOff     = "off"
	ModeObserve = "observe"
	ModeAutoBan = "auto_ban"

	DefaultContainerName = "panel-facility-reverse-proxy"

	maxTrackedKeys     = 2048
	maxSamplePathLen   = 160
	maxDomainLen       = 255
	maxHitsPerWindow   = 10000
	defaultWindowSecs  = 300
	defaultBanSecs     = 3600
	defaultThreshold   = 10
)

// RuleConfig configures detection for one threat category on the Agent.
type RuleConfig struct {
	Category           string
	Mode               string
	Threshold          int
	WindowSeconds      int
	BanDurationSeconds int
}

// Config is the compiled runtime configuration pushed by Panel.
type Config struct {
	Enabled        bool
	ContainerName  string
	Rules          []RuleConfig
	IgnoredIPs     []string
	SkipPrivateIPs bool
}

// Event is an aggregated threat observation flushed to Panel.
type Event struct {
	ClientIP         string
	Category         string
	Domain           string
	SamplePath       string
	LastStatus       int
	HitCount         int64
	FirstSeenUnix    int64
	LastSeenUnix     int64
	ThresholdReached bool
}

// AccessEntry represents the fields extracted from one nginx access log line.
type AccessEntry struct {
	ClientIP           string
	Method             string
	Path               string
	Status             int
	Domain             string
	At                 time.Time
	GatewayAuthDenied  bool
}

var (
	// Matches enhanced and legacy log_format main lines:
	// <ip> - <user> [<time>] "<method> <target> <proto>" <status> <bytes> "<ref>" "<ua>" "<xff>" [req_id=...] [host=<domain>]
	accessLogPattern = regexp.MustCompile(`^(\S+) \S+ \S+ \[([^\]]+)\] "([A-Z]+) ([^"\s]+)[^"]*" (\d{3}) \d+ "[^"]*" "[^"]*" "[^"]*"(.*)$`)
	hostFieldPattern = regexp.MustCompile(`\bhost=([^\s]+)`)
	scanSubstrings   = []string{
		"/.env", "/.git", "/.svn", "/.hg", "/.htaccess", "/.htpasswd", "/.ds_store",
		"/.aws/", "/.ssh/", "/wp-login.php", "/wp-admin", "/wp-content/debug",
		"/xmlrpc.php", "/phpmyadmin", "/pma/", "/adminer", "/actuator",
		"/boaform", "/cgi-bin/", "/vendor/phpunit", "/config.php", "/shell.php",
		"/eval-stdin.php", "/swagger-ui", "/.well-known/security", "../", "..\\",
		"/etc/passwd", "/proc/self/environ", "/backup.sql", "/dump.sql",
	}
	scanSuffixes = []string{
		".sql", ".bak", ".old", ".swp", ".tar.gz", ".tgz", ".ini", ".log", ".env",
	}
	authPathHints = []string{
		"/login", "/signin", "/sign-in", "/auth", "/token", "/oauth",
		"/api/v1/auth", "/session", "/wp-login", "/admin/login",
	}
	noisyNotFoundPaths = []string{
		"/favicon.ico", "/robots.txt", "/apple-touch-icon", "/.well-known/",
		"/sitemap.xml", "/manifest.json",
	}
)

// ParseAccessLogLine parses one nginx access log line in Panel's `main` format.
// It tolerates legacy lines without `host=`.
func ParseAccessLogLine(line string) (AccessEntry, bool) {
	line = strings.TrimSpace(line)
	if line == "" {
		return AccessEntry{}, false
	}
	m := accessLogPattern.FindStringSubmatch(line)
	if len(m) < 7 {
		return AccessEntry{}, false
	}
	ip, err := netip.ParseAddr(m[1])
	if err != nil {
		return AccessEntry{}, false
	}
	status, err := strconv.Atoi(m[5])
	if err != nil || status < 100 || status > 599 {
		return AccessEntry{}, false
	}
	at, err := time.Parse("02/Jan/2006:15:04:05 -0700", m[2])
	if err != nil {
		at = time.Now().UTC()
	} else {
		at = at.UTC()
	}
	domain := ""
	if hm := hostFieldPattern.FindStringSubmatch(m[6]); len(hm) > 1 {
		domain = sanitizeDomain(hm[1])
	}
	return AccessEntry{
		ClientIP:          ip.Unmap().String(),
		Method:            m[3],
		Path:              sanitizePath(m[4]),
		Status:            status,
		Domain:            domain,
		At:                at,
		GatewayAuthDenied: strings.Contains(m[6], "pgw=denied"),
	}, true
}

// Classify returns the threat category for one parsed access log entry, or ""
// if the request looks benign.
func Classify(entry AccessEntry) string {
	path := normalizeForMatch(entry.Path)
	if path == "" {
		return ""
	}
	if entry.Status == 429 {
		return CategoryRateLimit
	}
	if isPathScan(path) {
		return CategoryPathScan
	}
	// 网关统一认证登录流程返回的 401（未登录 XHR/无法确认导航）不是业务账号
	// 爆破，不得触发 auth_bruteforce 自动封禁；路径扫描等其余分类仍照常生效。
	if entry.Status == 401 && !entry.GatewayAuthDenied {
		return CategoryAuthBruteforce
	}
	if (entry.Status == 403 && isAuthPath(path)) || (entry.Method == "POST" && isAuthPath(path) && (entry.Status == 401 || entry.Status == 403)) {
		if entry.GatewayAuthDenied {
			return ""
		}
		return CategoryAuthBruteforce
	}
	if entry.Status == 403 {
		if entry.GatewayAuthDenied {
			return ""
		}
		return CategoryForbiddenProbe
	}
	if entry.Status == 404 && !isNoisyNotFound(path) {
		return CategoryErrorFlood
	}
	return ""
}

func isPathScan(lowerPath string) bool {
	for _, marker := range scanSubstrings {
		if strings.Contains(lowerPath, marker) {
			return true
		}
	}
	for _, suffix := range scanSuffixes {
		if strings.HasSuffix(lowerPath, suffix) {
			return true
		}
	}
	return false
}

func isAuthPath(lowerPath string) bool {
	for _, hint := range authPathHints {
		if strings.Contains(lowerPath, hint) {
			return true
		}
	}
	return false
}

func isNoisyNotFound(lowerPath string) bool {
	for _, prefix := range noisyNotFoundPaths {
		if strings.HasPrefix(lowerPath, prefix) {
			return true
		}
	}
	return false
}

func normalizeForMatch(raw string) string {
	cleaned := sanitizePath(raw)
	if cleaned == "" {
		return ""
	}
	if decoded, err := url.PathUnescape(cleaned); err == nil && decoded != "" {
		cleaned = decoded
	}
	// Second pass catches double-encoded traversal (%252e%252e).
	if decoded, err := url.PathUnescape(cleaned); err == nil && decoded != "" {
		cleaned = decoded
	}
	return strings.ToLower(cleaned)
}

func sanitizePath(raw string) string {
	if idx := strings.IndexAny(raw, "?#"); idx >= 0 {
		raw = raw[:idx]
	}
	raw = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(raw))
	if len(raw) > maxSamplePathLen {
		return raw[:maxSamplePathLen]
	}
	return raw
}

func sanitizeDomain(raw string) string {
	raw = strings.ToLower(strings.TrimSpace(raw))
	if idx := strings.IndexByte(raw, ':'); idx > 0 {
		raw = raw[:idx]
	}
	if len(raw) > maxDomainLen {
		return raw[:maxDomainLen]
	}
	return raw
}

type bucketKey struct {
	ip       string
	category string
}

type bucketState struct {
	hits             []int64 // sliding window timestamps (unix seconds)
	pendingCount     int64
	firstSeenUnix    int64
	lastSeenUnix     int64
	lastDomain       string
	lastSamplePath   string
	lastStatus       int
	thresholdReached bool
}

// Detector tracks per-(IP, category) sliding windows in memory and emits
// compact aggregated Events to Panel.
type Detector struct {
	mu             sync.Mutex
	enabled        bool
	skipPrivateIPs bool
	rules          map[string]RuleConfig
	ignoredAddrs   map[netip.Addr]struct{}
	ignoredPrefix  []netip.Prefix
	buckets        map[bucketKey]*bucketState
	dirtyThreshold bool
}

// NewDetector creates a Detector configured with cfg.
func NewDetector(cfg Config) *Detector {
	d := &Detector{
		buckets: make(map[bucketKey]*bucketState),
	}
	d.UpdateConfig(cfg)
	return d
}

// UpdateConfig replaces the active rules and ignore lists without dropping
// unrelated state.
func (d *Detector) UpdateConfig(cfg Config) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.enabled = cfg.Enabled
	d.skipPrivateIPs = cfg.SkipPrivateIPs
	rules := make(map[string]RuleConfig, len(cfg.Rules))
	for _, rule := range cfg.Rules {
		cat := strings.ToLower(strings.TrimSpace(rule.Category))
		mode := strings.ToLower(strings.TrimSpace(rule.Mode))
		if cat == "" || mode == "" || mode == ModeOff {
			continue
		}
		if rule.Threshold <= 0 {
			rule.Threshold = defaultThreshold
		}
		if rule.WindowSeconds <= 0 {
			rule.WindowSeconds = defaultWindowSecs
		}
		if rule.BanDurationSeconds <= 0 {
			rule.BanDurationSeconds = defaultBanSecs
		}
		rule.Category = cat
		rule.Mode = mode
		rules[cat] = rule
	}
	d.rules = rules
	addrs := map[netip.Addr]struct{}{}
	prefixes := make([]netip.Prefix, 0)
	for _, raw := range cfg.IgnoredIPs {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		if strings.Contains(raw, "/") {
			if p, err := netip.ParsePrefix(raw); err == nil {
				prefixes = append(prefixes, p.Masked())
			}
			continue
		}
		if a, err := netip.ParseAddr(raw); err == nil {
			addrs[a.Unmap()] = struct{}{}
		}
	}
	d.ignoredAddrs = addrs
	d.ignoredPrefix = prefixes
}

// ProcessLine parses and classifies one nginx log line. It returns true when
// any bucket newly crossed its threshold and callers should flush promptly.
func (d *Detector) ProcessLine(line string) bool {
	entry, ok := ParseAccessLogLine(line)
	if !ok {
		return false
	}
	return d.ProcessEntry(entry)
}

// ProcessEntry classifies and records one parsed access log entry.
func (d *Detector) ProcessEntry(entry AccessEntry) bool {
	category := Classify(entry)
	if category == "" {
		return false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.enabled {
		return false
	}
	rule, ok := d.rules[category]
	if !ok {
		return false
	}
	if d.shouldIgnoreLocked(entry.ClientIP) {
		return false
	}
	nowUnix := entry.At.UTC().Unix()
	if nowUnix <= 0 {
		nowUnix = time.Now().UTC().Unix()
	}
	cutoff := nowUnix - int64(rule.WindowSeconds)
	key := bucketKey{ip: entry.ClientIP, category: category}
	state := d.buckets[key]
	if state == nil {
		if len(d.buckets) >= maxTrackedKeys {
			d.evictOldestLocked()
		}
		state = &bucketState{firstSeenUnix: nowUnix}
		d.buckets[key] = state
	}
	// Prune hits outside the active sliding window.
	kept := state.hits[:0]
	for _, ts := range state.hits {
		if ts >= cutoff {
			kept = append(kept, ts)
		}
	}
	state.hits = append(kept, nowUnix)
	if len(state.hits) > maxHitsPerWindow {
		state.hits = state.hits[len(state.hits)-maxHitsPerWindow:]
	}
	state.pendingCount++
	if state.firstSeenUnix == 0 || nowUnix < state.firstSeenUnix {
		state.firstSeenUnix = nowUnix
	}
	state.lastSeenUnix = nowUnix
	if entry.Domain != "" {
		state.lastDomain = entry.Domain
	}
	if entry.Path != "" {
		state.lastSamplePath = entry.Path
	}
	state.lastStatus = entry.Status

	crossed := false
	if len(state.hits) >= rule.Threshold {
		if !state.thresholdReached {
			crossed = true
			d.dirtyThreshold = true
		}
		state.thresholdReached = true
	}
	return crossed
}

// Flush drains accumulated incremental counts into compact Events for upload.
func (d *Detector) Flush(now time.Time) []Event {
	d.mu.Lock()
	defer d.mu.Unlock()
	nowUnix := now.UTC().Unix()
	events := make([]Event, 0)
	for key, state := range d.buckets {
		rule, ok := d.rules[key.category]
		if !ok {
			delete(d.buckets, key)
			continue
		}
		cutoff := nowUnix - int64(rule.WindowSeconds)
		if state.pendingCount > 0 {
			events = append(events, Event{
				ClientIP:         key.ip,
				Category:         key.category,
				Domain:           state.lastDomain,
				SamplePath:       state.lastSamplePath,
				LastStatus:       state.lastStatus,
				HitCount:         state.pendingCount,
				FirstSeenUnix:    state.firstSeenUnix,
				LastSeenUnix:     state.lastSeenUnix,
				ThresholdReached: state.thresholdReached,
			})
			state.pendingCount = 0
		}
		if state.lastSeenUnix < cutoff {
			delete(d.buckets, key)
		}
	}
	d.dirtyThreshold = false
	return events
}

func (d *Detector) shouldIgnoreLocked(rawIP string) bool {
	addr, err := netip.ParseAddr(rawIP)
	if err != nil {
		return true
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsUnspecified() || addr.IsLinkLocalUnicast() {
		return true
	}
	if d.skipPrivateIPs && addr.IsPrivate() {
		return true
	}
	if _, ok := d.ignoredAddrs[addr]; ok {
		return true
	}
	for _, prefix := range d.ignoredPrefix {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func (d *Detector) evictOldestLocked() {
	var oldestKey bucketKey
	var oldestUnix int64
	first := true
	for k, v := range d.buckets {
		if v.pendingCount > 0 {
			continue
		}
		if first || v.lastSeenUnix < oldestUnix {
			oldestKey = k
			oldestUnix = v.lastSeenUnix
			first = false
		}
	}
	if !first {
		delete(d.buckets, oldestKey)
		return
	}
	for k, v := range d.buckets {
		if first || v.lastSeenUnix < oldestUnix {
			oldestKey = k
			oldestUnix = v.lastSeenUnix
			first = false
		}
	}
	if !first {
		delete(d.buckets, oldestKey)
	}
}
