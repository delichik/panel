package auth

import (
	"context"
	"strings"
	"testing"

	"panel/internal/modules/gatewayauth"
)

type fakeServiceTokenEntries struct {
	entries []gatewayauth.ServiceTokenEntry
}

func (f fakeServiceTokenEntries) GatewayServiceTokenEntries(context.Context) ([]gatewayauth.ServiceTokenEntry, error) {
	return append([]gatewayauth.ServiceTokenEntry(nil), f.entries...), nil
}

func newServiceTokenTestEnv(t *testing.T) (*Service, Session) {
	t.Helper()
	svc := newTestService(t)
	svc.SetServiceTokenEntries(fakeServiceTokenEntries{entries: []gatewayauth.ServiceTokenEntry{
		{Domain: "app.example.test", Kind: "application", Label: "App"},
		{Domain: "site.example.test", Kind: "facility"},
	}})
	session, err := svc.Login(context.Background(), "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	return svc, session
}

func TestServiceTokenCreateListRevokeAndLongTerm(t *testing.T) {
	svc, session := newServiceTokenTestEnv(t)
	ctx := context.Background()
	created, err := svc.CreateServiceToken(ctx, session.UserID, ServiceTokenCreateInput{
		Note: "jackett sync", Domain: "App.Example.Test", LongTerm: true,
	})
	if err != nil {
		t.Fatalf("create long-term service token: %v", err)
	}
	if !strings.HasPrefix(created.Token, serviceTokenPrefix) || len(created.Token) < 40 {
		t.Fatalf("service token = %q", created.Token)
	}
	if !created.LongTerm || created.ExpiresAt != nil || created.Status != "active" {
		t.Fatalf("long-term token view = %#v", created.ServiceTokenView)
	}
	if created.Domain != "app.example.test" || !created.EntryAvailable {
		t.Fatalf("token entry = %#v", created.ServiceTokenView)
	}
	var storedHash string
	if err := svc.db.QueryRowContext(ctx, `SELECT token_hash FROM gateway_auth_service_tokens WHERE id=?`, created.ID).Scan(&storedHash); err != nil {
		t.Fatal(err)
	}
	if storedHash == created.Token || storedHash != sha256Hex(created.Token) {
		t.Fatalf("service token must be stored hashed, got %q", storedHash)
	}

	temporary, err := svc.CreateServiceToken(ctx, session.UserID, ServiceTokenCreateInput{
		Note: "temporary", Domain: "site.example.test", ExpiresInSeconds: 600,
	})
	if err != nil {
		t.Fatalf("create temporary service token: %v", err)
	}
	if temporary.LongTerm || temporary.ExpiresAt == nil || temporary.Status != "active" {
		t.Fatalf("temporary token view = %#v", temporary.ServiceTokenView)
	}
	items, err := svc.ListServiceTokens(ctx, session.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 {
		t.Fatalf("service tokens = %d, want 2", len(items))
	}
	if err := svc.RevokeServiceToken(ctx, session.UserID, created.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	items, err = svc.ListServiceTokens(ctx, session.UserID)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.ID == created.ID {
			if item.Status != "revoked" {
				t.Fatalf("revoked token status = %q", item.Status)
			}
			return
		}
	}
	t.Fatalf("revoked service token missing from list: %#v", items)
}

func TestServiceTokenValidationRejectsBadInput(t *testing.T) {
	svc, session := newServiceTokenTestEnv(t)
	ctx := context.Background()
	for _, input := range []ServiceTokenCreateInput{
		{Domain: "", LongTerm: true},
		{Domain: "unknown.example.test", LongTerm: true},
		{Domain: "app.example.test", LongTerm: false, ExpiresInSeconds: 59},
		{Domain: "app.example.test", LongTerm: false, ExpiresInSeconds: serviceTokenMaxTTLSeconds + 1},
		{Domain: "app.example.test", LongTerm: true, Note: strings.Repeat("x", 201)},
	} {
		if _, err := svc.CreateServiceToken(ctx, session.UserID, input); err == nil {
			t.Fatalf("CreateServiceToken(%#v) succeeded, want validation error", input)
		}
	}
	if _, err := svc.CreateServiceToken(ctx, session.UserID, ServiceTokenCreateInput{Domain: "app.example.test", LongTerm: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateServiceToken(ctx, session.UserID, ServiceTokenCreateInput{Domain: "app.example.test", LongTerm: true}); err != nil {
		t.Fatal(err)
	}
}
