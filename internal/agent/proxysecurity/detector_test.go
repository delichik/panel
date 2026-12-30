package proxysecurity

import (
	"testing"
	"time"
)

func TestParseAccessLogLineAndClassify(t *testing.T) {
	now := time.Date(2026, 12, 24, 1, 0, 0, 0, time.UTC)
	ts := now.Format("02/Jan/2006:15:04:05 -0700")

	cases := []struct {
		name     string
		line     string
		wantIP   string
		wantDom  string
		wantPath string
		wantCat  string
	}{
		{
			name:     "path scan with host and query stripping",
			line:     `203.0.113.10 - - [` + ts + `] "GET /.env?token=secret HTTP/1.1" 404 153 "-" "curl/8.0" "-" req_id=abc host=app.example.com`,
			wantIP:   "203.0.113.10",
			wantDom:  "app.example.com",
			wantPath: "/.env",
			wantCat:  CategoryPathScan,
		},
		{
			name:     "double encoded traversal scan",
			line:     `203.0.113.11 - - [` + ts + `] "GET /files/%252e%252e/etc/passwd HTTP/1.1" 400 100 "-" "scanner" "-" req_id=def host=site.example.com`,
			wantIP:   "203.0.113.11",
			wantDom:  "site.example.com",
			wantPath: "/files/%252e%252e/etc/passwd",
			wantCat:  CategoryPathScan,
		},
		{
			name:     "login brute force",
			line:     `203.0.113.12 - - [` + ts + `] "POST /api/v1/auth/login HTTP/1.1" 401 42 "-" "Mozilla" "-" req_id=ghi host=panel.example.com`,
			wantIP:   "203.0.113.12",
			wantDom:  "panel.example.com",
			wantPath: "/api/v1/auth/login",
			wantCat:  CategoryAuthBruteforce,
		},
		{
			name:     "rate limit 429",
			line:     `203.0.113.13 - - [` + ts + `] "GET /api/data HTTP/1.1" 429 19 "-" "bot" "-" req_id=jkl host=api.example.com`,
			wantIP:   "203.0.113.13",
			wantDom:  "api.example.com",
			wantPath: "/api/data",
			wantCat:  CategoryRateLimit,
		},
		{
			name:     "forbidden probe 403",
			line:     `203.0.113.14 - - [` + ts + `] "GET /internal/admin HTTP/1.1" 403 99 "-" "probe" "-" req_id=mno`,
			wantIP:   "203.0.113.14",
			wantDom:  "",
			wantPath: "/internal/admin",
			wantCat:  CategoryForbiddenProbe,
		},
		{
			name:     "404 flood ignores favicon",
			line:     `203.0.113.15 - - [` + ts + `] "GET /favicon.ico HTTP/1.1" 404 0 "-" "Mozilla" "-" req_id=pqr host=web.example.com`,
			wantIP:   "203.0.113.15",
			wantDom:  "web.example.com",
			wantPath: "/favicon.ico",
			wantCat:  "",
		},
		{
			name:     "404 flood detects random path",
			line:     `203.0.113.16 - - [` + ts + `] "GET /missing-page-123 HTTP/1.1" 404 0 "-" "bot" "-" req_id=stu host=web.example.com`,
			wantIP:   "203.0.113.16",
			wantDom:  "web.example.com",
			wantPath: "/missing-page-123",
			wantCat:  CategoryErrorFlood,
		},
		{
			name:     "gateway auth missing credential is not brute force",
			line:     `203.0.113.17 - - [` + ts + `] "GET /api/data HTTP/1.1" 401 0 "-" "Mozilla" "-" req_id=vwx host=app.example.com pgw=denied`,
			wantIP:   "203.0.113.17",
			wantDom:  "app.example.com",
			wantPath: "/api/data",
			wantCat:  "",
		},
		{
			name:     "gateway auth denial still detects path scan",
			line:     `203.0.113.18 - - [` + ts + `] "GET /.env HTTP/1.1" 401 0 "-" "scanner" "-" req_id=yz1 host=app.example.com pgw=denied`,
			wantIP:   "203.0.113.18",
			wantDom:  "app.example.com",
			wantPath: "/.env",
			wantCat:  CategoryPathScan,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			entry, ok := ParseAccessLogLine(tc.line)
			if !ok {
				t.Fatalf("failed to parse log line: %s", tc.line)
			}
			if entry.ClientIP != tc.wantIP || entry.Domain != tc.wantDom || entry.Path != tc.wantPath {
				t.Fatalf("parsed = (%q, %q, %q), want (%q, %q, %q)", entry.ClientIP, entry.Domain, entry.Path, tc.wantIP, tc.wantDom, tc.wantPath)
			}
			if got := Classify(entry); got != tc.wantCat {
				t.Fatalf("Classify() = %q, want %q", got, tc.wantCat)
			}
		})
	}
}

func TestDetectorThresholdAndIgnoreLists(t *testing.T) {
	base := time.Date(2026, 12, 24, 2, 0, 0, 0, time.UTC)
	d := NewDetector(Config{
		Enabled:        true,
		SkipPrivateIPs: true,
		IgnoredIPs:     []string{"198.51.100.5", "203.0.113.0/24"},
		Rules: []RuleConfig{
			{Category: CategoryPathScan, Mode: ModeAutoBan, Threshold: 2, WindowSeconds: 300, BanDurationSeconds: 3600},
			{Category: CategoryErrorFlood, Mode: ModeOff, Threshold: 1, WindowSeconds: 300, BanDurationSeconds: 600},
		},
	})

	// Loopback, private, allowlisted, and off-category entries must be ignored.
	for _, entry := range []AccessEntry{
		{ClientIP: "127.0.0.1", Method: "GET", Path: "/.env", Status: 404, At: base},
		{ClientIP: "10.0.0.9", Method: "GET", Path: "/.env", Status: 404, At: base},
		{ClientIP: "198.51.100.5", Method: "GET", Path: "/.env", Status: 404, At: base},
		{ClientIP: "203.0.113.42", Method: "GET", Path: "/.env", Status: 404, At: base},
		{ClientIP: "198.51.100.99", Method: "GET", Path: "/random-404", Status: 404, At: base},
	} {
		if d.ProcessEntry(entry) {
			t.Fatalf("unexpected threshold hit for ignored entry %+v", entry)
		}
	}

	// Attacker crosses threshold on second hit.
	if d.ProcessEntry(AccessEntry{ClientIP: "198.51.100.88", Method: "GET", Path: "/.env", Status: 404, Domain: "a.example.com", At: base}) {
		t.Fatal("threshold should not fire on first hit")
	}
	if !d.ProcessEntry(AccessEntry{ClientIP: "198.51.100.88", Method: "GET", Path: "/.git/config", Status: 404, Domain: "a.example.com", At: base.Add(10 * time.Second)}) {
		t.Fatal("threshold should fire on second hit")
	}
	events := d.Flush(base.Add(15 * time.Second))
	if len(events) != 1 {
		t.Fatalf("events len = %d, want 1 (%+v)", len(events), events)
	}
	if events[0].ClientIP != "198.51.100.88" || events[0].Category != CategoryPathScan || events[0].HitCount != 2 || !events[0].ThresholdReached {
		t.Fatalf("unexpected event: %+v", events[0])
	}
}
