package gatewayauth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestAuthorizeHandlerRedirectsToLoginWithoutValidSSO(t *testing.T) {
	env := newGatewayTestEnv(t)
	created := createTransaction(t, env, "srv-1", "app.example.test", "state-login", "verifier-login", "/after")
	handler := env.svc.Handler()

	req := httptest.NewRequest(http.MethodGet, AuthorizePath+"?tx_id="+url.QueryEscape(created.TxID), nil)
	rec := httptest.NewRecorder()
	handler.Authorize(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302, body=%s", rec.Code, rec.Body.String())
	}
	wantLocation := "/login?redirect=" + url.QueryEscape(AuthorizePath+"?tx_id="+created.TxID)
	if got := rec.Header().Get("Location"); got != wantLocation {
		t.Fatalf("location = %q, want %q", got, wantLocation)
	}
	if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("security headers = cache:%q referrer:%q", rec.Header().Get("Cache-Control"), rec.Header().Get("Referrer-Policy"))
	}

	// An invalid (expired/unknown) SSO cookie must also go to login, not loop
	// or leak details.
	req = httptest.NewRequest(http.MethodGet, AuthorizePath+"?tx_id="+url.QueryEscape(created.TxID), nil)
	req.AddCookie(&http.Cookie{Name: SSOCookieName, Value: "stale-token"})
	rec = httptest.NewRecorder()
	handler.Authorize(rec, req)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != wantLocation {
		t.Fatalf("invalid cookie response = %d %q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestAuthorizeHandlerRedirectsToCallbackWithValidSSO(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: env.clock.Now().Add(time.Hour)}
	state := "state-callback"
	verifier := "verifier-callback-1234567890"
	created := createTransaction(t, env, "srv-1", "app.example.test", state, verifier, "/after")

	req := httptest.NewRequest(http.MethodGet, AuthorizePath+"?tx_id="+url.QueryEscape(created.TxID), nil)
	req.AddCookie(&http.Cookie{Name: SSOCookieName, Value: "sso-1"})
	rec := httptest.NewRecorder()
	env.svc.Handler().Authorize(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302, body=%s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("security headers = cache:%q referrer:%q", rec.Header().Get("Cache-Control"), rec.Header().Get("Referrer-Policy"))
	}
	location := rec.Header().Get("Location")
	if !strings.HasPrefix(location, "https://app.example.test"+CallbackPath+"?") {
		t.Fatalf("callback location = %q", location)
	}
	code, callbackState := parseCallbackCode(t, location)
	if code == "" || callbackState != state {
		t.Fatalf("callback = %q missing code/state", location)
	}

	// The issued code must be redeemable by the gateway node.
	resp := env.svc.HandleGatewayRequest(ctx, "srv-1", GatewayRequest{
		Kind:         KindRedeemCode,
		ServerID:     "srv-1",
		Domain:       "app.example.test",
		TxID:         created.TxID,
		State:        callbackState,
		Code:         code,
		CodeVerifier: verifier,
	})
	if !resp.OK || resp.AccessToken == "" {
		t.Fatalf("redeem after handler callback failed: %#v", resp)
	}
}

func TestAuthorizeHandlerRejectsMissingOrUnknownTransaction(t *testing.T) {
	env := newGatewayTestEnv(t)
	handler := env.svc.Handler()
	cases := []struct {
		name   string
		target string
	}{
		{name: "missing tx_id", target: AuthorizePath},
		{name: "unknown tx_id", target: AuthorizePath + "?tx_id=gtx_unknown"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.target, nil)
			rec := httptest.NewRecorder()
			handler.Authorize(rec, req)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400, body=%s", rec.Code, rec.Body.String())
			}
			if rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
				t.Fatal("error responses must also carry no-store/no-referrer")
			}
		})
	}
}

func TestAuthorizeHandlerRegistersRoute(t *testing.T) {
	env := newGatewayTestEnv(t)
	mux := http.NewServeMux()
	env.svc.Handler().RegisterRoutes(mux)
	req := httptest.NewRequest(http.MethodGet, AuthorizePath, nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("registered route status = %d, want 400 (missing tx_id)", rec.Code)
	}
}
