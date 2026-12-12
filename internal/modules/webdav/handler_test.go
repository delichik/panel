package webdav

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	xwebdav "golang.org/x/net/webdav"

	"panel/internal/modules/backups"
)

type fakeVerifier struct {
	enabled bool
	user    string
	pass    string
}

func (f *fakeVerifier) WebDAVEnabled() bool { return f.enabled }
func (f *fakeVerifier) VerifyWebDAVCredentials(username, password string) bool {
	return f.enabled && username == f.user && password == f.pass
}

func TestWebDAVMultiMountAuthReadOnlyAndBrowserHTML(t *testing.T) {
	dataRoot := t.TempDir()
	sysDir := backups.SystemBackupsDir(dataRoot)
	if err := os.MkdirAll(sysDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sysDir, "system-20261205.panel-backup"), []byte("encrypted-system"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sysDir, ".in-progress.tmp"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}

	appDir := backups.AppBackupsDir(dataRoot, "Wiki", "abcd1234")
	if err := os.MkdirAll(appDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "wiki-20261204-020000-cccc.app-backup"), []byte("encrypted-app"), 0o600); err != nil {
		t.Fatal(err)
	}

	extraDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(extraDir, "readme.txt"), []byte("hello-mount"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Verify HTML escaping for special filename characters.
	if err := os.WriteFile(filepath.Join(extraDir, "a&b.txt"), []byte("xss-check"), 0o600); err != nil {
		t.Fatal(err)
	}

	backupsEnabled := true
	extraEnabled := true
	verifier := &fakeVerifier{enabled: false, user: "davuser", pass: "strong-dav-pass"}
	h := NewHandler(verifier,
		Mount{
			Name:       "backups",
			FileSystem: backups.NewReadOnlyFS(dataRoot),
			EnsureRoot: func() { _ = os.MkdirAll(backups.BackupsRootDir(dataRoot), 0o700) },
			Enabled:    func() bool { return backupsEnabled },
		},
		Mount{
			Name:       "shared",
			FileSystem: xwebdav.Dir(extraDir),
			Enabled:    func() bool { return extraEnabled },
		},
	)

	// Disabled service -> 404.
	req := httptest.NewRequest(http.MethodGet, "/webdav/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("disabled WebDAV status = %d, want 404", rec.Code)
	}

	// Enabled -> unauthenticated returns 401 + Basic realm.
	verifier.enabled = true
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Header().Get("WWW-Authenticate"), `Basic realm="Seamark WebDAV"`) {
		t.Fatalf("unauthenticated status=%d header=%q", rec.Code, rec.Header().Get("WWW-Authenticate"))
	}

	// Mutating methods -> 405 Method Not Allowed.
	for _, method := range []string{http.MethodPut, http.MethodDelete, "MKCOL", "MOVE", "COPY", "PROPPATCH"} {
		mreq := httptest.NewRequest(method, "/webdav/backups/system/system-20261205.panel-backup", strings.NewReader("x"))
		mreq.SetBasicAuth("davuser", "strong-dav-pass")
		mrec := httptest.NewRecorder()
		h.ServeHTTP(mrec, mreq)
		if mrec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s status = %d, want 405", method, mrec.Code)
		}
	}

	// Bare /webdav redirects to /webdav/ on GET for browser navigation.
	rreq := httptest.NewRequest(http.MethodGet, "/webdav", nil)
	rreq.SetBasicAuth("davuser", "strong-dav-pass")
	rrec := httptest.NewRecorder()
	h.ServeHTTP(rrec, rreq)
	if rrec.Code != http.StatusMovedPermanently || rrec.Header().Get("Location") != "/webdav/" {
		t.Fatalf("GET /webdav redirect status=%d loc=%q", rrec.Code, rrec.Header().Get("Location"))
	}

	// GET /webdav/ returns HTML directory index listing both enabled mounts.
	rootReq := httptest.NewRequest(http.MethodGet, "/webdav/", nil)
	rootReq.SetBasicAuth("davuser", "strong-dav-pass")
	rootRec := httptest.NewRecorder()
	h.ServeHTTP(rootRec, rootReq)
	if rootRec.Code != http.StatusOK || !strings.Contains(rootRec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("GET /webdav/ status=%d ct=%q", rootRec.Code, rootRec.Header().Get("Content-Type"))
	}
	rootBody := rootRec.Body.String()
	if !strings.Contains(rootBody, `href="backups/"`) || !strings.Contains(rootBody, `href="shared/"`) {
		t.Fatalf("root HTML missing mounts: %s", rootBody)
	}

	// HEAD /webdav/ returns 200 text/html with empty body.
	headReq := httptest.NewRequest(http.MethodHead, "/webdav/", nil)
	headReq.SetBasicAuth("davuser", "strong-dav-pass")
	headRec := httptest.NewRecorder()
	h.ServeHTTP(headRec, headReq)
	if headRec.Code != http.StatusOK || headRec.Body.Len() != 0 {
		t.Fatalf("HEAD /webdav/ status=%d len=%d", headRec.Code, headRec.Body.Len())
	}

	// GET /webdav/backups/system/ renders HTML listing with real archive, parent link, and hides .tmp.
	sysReq := httptest.NewRequest(http.MethodGet, "/webdav/backups/system/", nil)
	sysReq.SetBasicAuth("davuser", "strong-dav-pass")
	sysRec := httptest.NewRecorder()
	h.ServeHTTP(sysRec, sysReq)
	if sysRec.Code != http.StatusOK {
		t.Fatalf("GET /webdav/backups/system/ status=%d", sysRec.Code)
	}
	sysBody := sysRec.Body.String()
	if !strings.Contains(sysBody, "system-20261205.panel-backup") ||
		strings.Contains(sysBody, backups.WebDAVLatestSystemFilename) ||
		!strings.Contains(sysBody, `href="/webdav/backups/"`) ||
		strings.Contains(sysBody, ".in-progress.tmp") {
		t.Fatalf("unexpected system HTML index: %s", sysBody)
	}

	// GET /webdav/backups/latest/ renders one stable entry per system/app source.
	latestReq := httptest.NewRequest(http.MethodGet, "/webdav/backups/latest/", nil)
	latestReq.SetBasicAuth("davuser", "strong-dav-pass")
	latestRec := httptest.NewRecorder()
	h.ServeHTTP(latestRec, latestReq)
	if latestRec.Code != http.StatusOK {
		t.Fatalf("GET /webdav/backups/latest/ status=%d", latestRec.Code)
	}
	latestBody := latestRec.Body.String()
	if !strings.Contains(latestBody, backups.WebDAVLatestSystemFilename) ||
		!strings.Contains(latestBody, "wiki-abcd1234"+backups.WebDAVLatestAppSuffix) ||
		strings.Contains(latestBody, ".in-progress.tmp") {
		t.Fatalf("unexpected latest HTML index: %s", latestBody)
	}

	// The backup mount root exposes the virtual latest directory.
	backupsReq := httptest.NewRequest(http.MethodGet, "/webdav/backups/", nil)
	backupsReq.SetBasicAuth("davuser", "strong-dav-pass")
	backupsRec := httptest.NewRecorder()
	h.ServeHTTP(backupsRec, backupsReq)
	if backupsRec.Code != http.StatusOK || !strings.Contains(backupsRec.Body.String(), `href="latest/"`) {
		t.Fatalf("unexpected backups root HTML index: status=%d body=%s", backupsRec.Code, backupsRec.Body.String())
	}

	// HTML index escapes special characters in filenames.
	sharedReq := httptest.NewRequest(http.MethodGet, "/webdav/shared/", nil)
	sharedReq.SetBasicAuth("davuser", "strong-dav-pass")
	sharedRec := httptest.NewRecorder()
	h.ServeHTTP(sharedRec, sharedReq)
	if sharedRec.Code != http.StatusOK || strings.Contains(sharedRec.Body.String(), "a&b.txt") || !strings.Contains(sharedRec.Body.String(), "a&amp;b.txt") {
		t.Fatalf("expected escaped HTML filename in shared listing: status=%d body=%s", sharedRec.Code, sharedRec.Body.String())
	}

	// GET on latest entries streams the newest archive contents.
	fileReq := httptest.NewRequest(http.MethodGet, "/webdav/backups/latest/"+backups.WebDAVLatestSystemFilename, nil)
	fileReq.SetBasicAuth("davuser", "strong-dav-pass")
	fileRec := httptest.NewRecorder()
	h.ServeHTTP(fileRec, fileReq)
	if fileRec.Code != http.StatusOK || fileRec.Body.String() != "encrypted-system" {
		t.Fatalf("GET latest system file status=%d body=%q", fileRec.Code, fileRec.Body.String())
	}
	appFileReq := httptest.NewRequest(http.MethodGet, "/webdav/backups/latest/wiki-abcd1234"+backups.WebDAVLatestAppSuffix, nil)
	appFileReq.SetBasicAuth("davuser", "strong-dav-pass")
	appFileRec := httptest.NewRecorder()
	h.ServeHTTP(appFileRec, appFileReq)
	if appFileRec.Code != http.StatusOK || appFileRec.Body.String() != "encrypted-app" {
		t.Fatalf("GET latest app file status=%d body=%q", appFileRec.Code, appFileRec.Body.String())
	}

	// PROPFIND on /webdav/ and /webdav/backups/system/ still works for WebDAV clients (rclone / TrueNAS).
	pfRootReq := httptest.NewRequest("PROPFIND", "/webdav/", nil)
	pfRootReq.Header.Set("Depth", "1")
	pfRootReq.SetBasicAuth("davuser", "strong-dav-pass")
	pfRootRec := httptest.NewRecorder()
	h.ServeHTTP(pfRootRec, pfRootReq)
	if pfRootRec.Code != http.StatusMultiStatus || !strings.Contains(pfRootRec.Body.String(), "/webdav/backups") {
		t.Fatalf("PROPFIND /webdav/ status=%d body=%s", pfRootRec.Code, pfRootRec.Body.String())
	}

	pfSysReq := httptest.NewRequest("PROPFIND", "/webdav/backups/system/", nil)
	pfSysReq.Header.Set("Depth", "1")
	pfSysReq.SetBasicAuth("davuser", "strong-dav-pass")
	pfSysRec := httptest.NewRecorder()
	h.ServeHTTP(pfSysRec, pfSysReq)
	if pfSysRec.Code != http.StatusMultiStatus ||
		!strings.Contains(pfSysRec.Body.String(), "system-20261205.panel-backup") ||
		strings.Contains(pfSysRec.Body.String(), backups.WebDAVLatestSystemFilename) ||
		strings.Contains(pfSysRec.Body.String(), ".in-progress.tmp") {
		t.Fatalf("PROPFIND /webdav/backups/system/ status=%d body=%s", pfSysRec.Code, pfSysRec.Body.String())
	}

	pfLatestReq := httptest.NewRequest("PROPFIND", "/webdav/backups/latest/", nil)
	pfLatestReq.Header.Set("Depth", "1")
	pfLatestReq.SetBasicAuth("davuser", "strong-dav-pass")
	pfLatestRec := httptest.NewRecorder()
	h.ServeHTTP(pfLatestRec, pfLatestReq)
	if pfLatestRec.Code != http.StatusMultiStatus ||
		!strings.Contains(pfLatestRec.Body.String(), backups.WebDAVLatestSystemFilename) ||
		!strings.Contains(pfLatestRec.Body.String(), "wiki-abcd1234"+backups.WebDAVLatestAppSuffix) {
		t.Fatalf("PROPFIND /webdav/backups/latest/ status=%d body=%s", pfLatestRec.Code, pfLatestRec.Body.String())
	}

	// Disabling a mount hides it from root listing and returns 404 on direct access.
	backupsEnabled = false
	disabledMountReq := httptest.NewRequest(http.MethodGet, "/webdav/backups/system/system-20261205.panel-backup", nil)
	disabledMountReq.SetBasicAuth("davuser", "strong-dav-pass")
	disabledMountRec := httptest.NewRecorder()
	h.ServeHTTP(disabledMountRec, disabledMountReq)
	if disabledMountRec.Code != http.StatusNotFound {
		t.Fatalf("disabled mount GET status=%d, want 404", disabledMountRec.Code)
	}
	rootRec2 := httptest.NewRecorder()
	h.ServeHTTP(rootRec2, rootReq)
	if strings.Contains(rootRec2.Body.String(), `href="backups/"`) || !strings.Contains(rootRec2.Body.String(), `href="shared/"`) {
		t.Fatalf("disabled mount should be hidden from root listing: %s", rootRec2.Body.String())
	}
}

func TestWebDAVPerIPAuthLockout(t *testing.T) {
	verifier := &fakeVerifier{enabled: true, user: "davuser", pass: "correct-pass"}
	h := NewHandler(verifier)

	for i := 0; i < maxAuthFailures; i++ {
		req := httptest.NewRequest(http.MethodGet, "/webdav/", nil)
		req.RemoteAddr = "198.51.100.20:12345"
		req.SetBasicAuth("davuser", "wrong-pass")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i+1, rec.Code)
		}
	}

	// Next request from same IP is locked out with 429 even with valid credentials.
	lockedReq := httptest.NewRequest(http.MethodGet, "/webdav/", nil)
	lockedReq.RemoteAddr = "198.51.100.20:54321"
	lockedReq.SetBasicAuth("davuser", "correct-pass")
	lockedRec := httptest.NewRecorder()
	h.ServeHTTP(lockedRec, lockedReq)
	if lockedRec.Code != http.StatusTooManyRequests {
		t.Fatalf("locked IP status = %d, want 429", lockedRec.Code)
	}

	// Different IP is unaffected.
	otherReq := httptest.NewRequest(http.MethodGet, "/webdav/", nil)
	otherReq.RemoteAddr = "198.51.100.21:12345"
	otherReq.SetBasicAuth("davuser", "correct-pass")
	otherRec := httptest.NewRecorder()
	h.ServeHTTP(otherRec, otherReq)
	if otherRec.Code != http.StatusOK {
		t.Fatalf("other IP status = %d, want 200", otherRec.Code)
	}
}

type fakeStyleProvider struct {
	appearance AppearanceConfig
	lang       string
}

func (f *fakeStyleProvider) WebDAVAppearance(_ context.Context) AppearanceConfig { return f.appearance }
func (f *fakeStyleProvider) WebDAVLanguage(_ context.Context) string             { return f.lang }

func TestWebDAVHTMLStyleSyncAndSecurity(t *testing.T) {
	extraDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(extraDir, "archive.panel-backup"), []byte("payload"), 0o600); err != nil {
		t.Fatal(err)
	}

	verifier := &fakeVerifier{enabled: true, user: "davuser", pass: "strong-dav-pass"}
	h := NewHandler(verifier, Mount{
		Name:       "shared",
		FileSystem: xwebdav.Dir(extraDir),
	})
	h.SetStyleProvider(&fakeStyleProvider{
		appearance: AppearanceConfig{
			ThemeMode:  "dark",
			Mica:       true,
			Accent:     "teal",
			Background: "preset",
			PresetID:   "aurora",
		},
		lang: "zh-CN",
	})

	req := httptest.NewRequest(http.MethodGet, "/webdav/shared/", nil)
	req.SetBasicAuth("davuser", "strong-dav-pass")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /webdav/shared/ status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{
		`lang="zh-CN"`,
		`data-theme="dark"`,
		`data-mica="on"`,
		`data-accent="teal"`,
		`data-background="preset"`,
		`data-preset="aurora"`,
		`返回面板`,
		`只读`,
		`<time datetime="`,
		`#ic-archive`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("WebDAV HTML missing %q", want)
		}
	}
	csp := rec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'nonce-") || strings.Contains(csp, "unsafe-eval") {
		t.Fatalf("unexpected CSP header: %q", csp)
	}

	// Invalid thumbDataURL must be rejected and downgraded to none (no CSS injection).
	h.SetStyleProvider(&fakeStyleProvider{
		appearance: AppearanceConfig{
			ThemeMode:    "invalid",
			Mica:         false,
			Accent:       "evil",
			Background:   "image",
			ThumbDataURL: `javascript:alert(1)');body{background:red}`,
		},
		lang: "en",
	})
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req)
	body2 := rec2.Body.String()
	if strings.Contains(body2, "javascript:") || !strings.Contains(body2, `data-theme="system"`) || !strings.Contains(body2, `data-accent="blue"`) || !strings.Contains(body2, `data-background="none"`) {
		t.Fatalf("expected invalid appearance values to be sanitized: %s", body2)
	}
}

