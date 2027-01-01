package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"panel/internal/modules/gatewayauth"
	httpx "panel/internal/platform/http"
)

func responseToken(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var envelope httpx.Envelope
	if err := json.NewDecoder(rec.Body).Decode(&envelope); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	data, ok := envelope.Data.(map[string]any)
	if !ok {
		t.Fatalf("response data = %T, want object", envelope.Data)
	}
	token, _ := data["token"].(string)
	return token
}

func cookieNamed(rec *httptest.ResponseRecorder, name string) (*http.Cookie, string) {
	for _, raw := range rec.Header().Values("Set-Cookie") {
		if !strings.HasPrefix(raw, name+"=") {
			continue
		}
		response := &http.Response{Header: http.Header{"Set-Cookie": []string{raw}}}
		for _, parsed := range response.Cookies() {
			if parsed.Name == name {
				return parsed, raw
			}
		}
	}
	return nil, ""
}

func TestGatewayLoginSetsSSOCookieForRegularSessionOnly(t *testing.T) {
	svc := newTestService(t)
	handler := NewHandler(svc)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"username":"admin","password":"admin"}`))
	rec := httptest.NewRecorder()
	handler.Login(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status = %d, body=%s", rec.Code, rec.Body.String())
	}
	token := responseToken(t, rec)
	cookie, raw := cookieNamed(rec, gatewayauth.SSOCookieName)
	if cookie == nil {
		t.Fatalf("regular login must set %s; headers=%v", gatewayauth.SSOCookieName, rec.Header().Values("Set-Cookie"))
	}
	if cookie.Value != token || token == "" {
		t.Fatalf("SSO cookie value must equal the session token")
	}
	if cookie.Path != gatewayauth.SSOCookiePath {
		t.Fatalf("SSO cookie path = %q, want %q", cookie.Path, gatewayauth.SSOCookiePath)
	}
	if strings.HasPrefix(cookie.Name, "__Host-") && cookie.Path != "/" {
		t.Fatalf("browser would reject %s with Path=%q", cookie.Name, cookie.Path)
	}
	if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("SSO cookie flags = %#v", cookie)
	}
	if strings.Contains(strings.ToLower(raw), "max-age") || cookie.MaxAge != 0 {
		t.Fatalf("regular login SSO cookie must be a session cookie, raw=%q", raw)
	}
}

func TestGatewayCredentialLoginDoesNotSetSSOCookie(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	admin, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	if _, err := svc.UpdateAccount(ctx, admin.UserID, AccountUpdate{
		CurrentPassword: "admin", Username: "admin", NewPassword: "new-admin-pass-123",
	}); err != nil {
		t.Fatalf("update account: %v", err)
	}
	admin, err = svc.Login(ctx, "admin", "new-admin-pass-123")
	if err != nil {
		t.Fatalf("relogin: %v", err)
	}
	cred, err := svc.CreateAccessCredential(ctx, admin.UserID, AccessCredentialCreateInput{
		Note: "temp", ExpiresInSeconds: 600, Scope: "readwrite", AllowManagement: false,
	})
	if err != nil {
		t.Fatalf("create credential: %v", err)
	}
	handler := NewHandler(svc)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"credential":"`+cred.Token+`"}`))
	rec := httptest.NewRecorder()
	handler.Login(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("credential login status = %d, body=%s", rec.Code, rec.Body.String())
	}
	for _, raw := range rec.Header().Values("Set-Cookie") {
		if strings.HasPrefix(raw, gatewayauth.SSOCookieName+"=") {
			t.Fatalf("temporary credential login must not set the SSO cookie: %q", raw)
		}
	}
}

func TestGatewaySessionRestoreRefreshesSSOCookieForExistingSession(t *testing.T) {
	svc := newTestService(t)
	sess, err := svc.Login(context.Background(), "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	handler := NewHandler(svc)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil)
	req.Header.Set("Authorization", "Bearer "+sess.Token)
	rec := httptest.NewRecorder()
	handler.Session(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("session restore status = %d, body=%s", rec.Code, rec.Body.String())
	}
	cookie, _ := cookieNamed(rec, gatewayauth.SSOCookieName)
	if cookie == nil || cookie.Value != sess.Token {
		t.Fatalf("session restore must refresh the gateway SSO cookie, headers=%v", rec.Header().Values("Set-Cookie"))
	}
	if cookie.Path != gatewayauth.SSOCookiePath || !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("restored SSO cookie flags = %#v", cookie)
	}
	if strings.HasPrefix(cookie.Name, "__Host-") && cookie.Path != "/" {
		t.Fatalf("browser would reject %s with Path=%q", cookie.Name, cookie.Path)
	}
}

func TestGatewaySessionRestoreSkipsSSOCookieForCredential(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	admin, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	cred, err := svc.CreateAccessCredential(ctx, admin.UserID, AccessCredentialCreateInput{
		Note: "temp", ExpiresInSeconds: 600, Scope: "readwrite", AllowManagement: false,
	})
	if err != nil {
		t.Fatalf("create credential: %v", err)
	}
	handler := NewHandler(svc)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/session", nil)
	req.Header.Set("Authorization", "Bearer "+cred.Token)
	rec := httptest.NewRecorder()
	handler.Session(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("credential session restore status = %d, body=%s", rec.Code, rec.Body.String())
	}
	for _, raw := range rec.Header().Values("Set-Cookie") {
		if strings.HasPrefix(raw, gatewayauth.SSOCookieName+"=") {
			t.Fatalf("temporary credential restore must not set SSO cookie: %q", raw)
		}
	}
}

func assertClearedSSOCookie(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	cookie, raw := cookieNamed(rec, gatewayauth.SSOCookieName)
	if cookie == nil {
		t.Fatalf("expected clearing Set-Cookie for %s, headers=%v", gatewayauth.SSOCookieName, rec.Header().Values("Set-Cookie"))
	}
	if cookie.Value != "" {
		t.Fatalf("clearing cookie value = %q, want empty", cookie.Value)
	}
	if cookie.Path != gatewayauth.SSOCookiePath || !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("clearing cookie attributes = %#v", cookie)
	}
	if !strings.Contains(raw, "Max-Age=0") {
		t.Fatalf("clearing cookie must carry Max-Age=0, raw=%q", raw)
	}
}

func TestGatewayLogoutClearsSSOCookie(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	sess, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	handler := NewHandler(svc)
	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/auth/logout", svc.RequireAuthAllowPasswordChange(svc.RejectCredentials(http.HandlerFunc(handler.Logout))))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	req.Header.Set("Authorization", "Bearer "+sess.Token)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("logout status = %d, body=%s", rec.Code, rec.Body.String())
	}
	assertClearedSSOCookie(t, rec)
}

func TestGatewayUpdateAccountClearsSSOCookie(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	sess, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	handler := NewHandler(svc)
	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/auth/account", svc.RequireAuthAllowPasswordChange(svc.RejectCredentials(http.HandlerFunc(handler.UpdateAccount))))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/account", bytes.NewBufferString(`{"currentPassword":"admin","newPassword":"new-admin-pass-123"}`))
	req.Header.Set("Authorization", "Bearer "+sess.Token)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("update account status = %d, body=%s", rec.Code, rec.Body.String())
	}
	assertClearedSSOCookie(t, rec)
}

func TestGatewayUpdateJWTSecretClearsSSOCookie(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	admin, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	if _, err := svc.UpdateAccount(ctx, admin.UserID, AccountUpdate{
		CurrentPassword: "admin", Username: "admin", NewPassword: "new-admin-pass-123",
	}); err != nil {
		t.Fatalf("update account: %v", err)
	}
	admin, err = svc.Login(ctx, "admin", "new-admin-pass-123")
	if err != nil {
		t.Fatalf("relogin: %v", err)
	}
	handler := NewHandler(svc)
	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/auth/jwt-secret", svc.RequireAuth(svc.RejectCredentials(svc.RequirePermission("settings.security", http.HandlerFunc(handler.UpdateJWTSecret)))))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/jwt-secret", nil)
	req.Header.Set("Authorization", "Bearer "+admin.Token)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("update jwt secret status = %d, body=%s", rec.Code, rec.Body.String())
	}
	assertClearedSSOCookie(t, rec)
}

func TestGatewayLogoutHookFailureDoesNotClearSSOCookie(t *testing.T) {
	ctx := context.Background()
	svc := newTestService(t)
	sess, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	svc.sessionLifecycleHook = func(context.Context, string, bool) error {
		return errors.New("revocation failed")
	}
	handler := NewHandler(svc)
	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/auth/logout", svc.RequireAuthAllowPasswordChange(svc.RejectCredentials(http.HandlerFunc(handler.Logout))))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	req.Header.Set("Authorization", "Bearer "+sess.Token)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("logout hook failure status = %d, want 500", rec.Code)
	}
	for _, raw := range rec.Header().Values("Set-Cookie") {
		if strings.HasPrefix(raw, gatewayauth.SSOCookieName+"=") {
			t.Fatalf("failed logout must not report a cleared SSO cookie: %q", raw)
		}
	}
}
