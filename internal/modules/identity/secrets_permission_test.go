package auth

import (
	"testing"
)

func TestSecretRevealRoutesRequireSecretsRead(t *testing.T) {
	paths := []string{
		"/api/v1/credentials/cred_1/secret",
		"/api/v1/servers/srv_1/proxy-secret",
		"/api/v1/dns/domains/dom_1/secret",
		"/api/v1/certificates/cert_1/secret",
		"/api/v1/key-assets/ka_1/secret",
		"/api/v1/settings/runtime/backups/password",
	}
	for _, p := range paths {
		perm, ok := RequiredPermission("GET", p)
		if !ok || perm != "secrets.read" {
			t.Errorf("RequiredPermission(GET, %s) = (%q, %v), want (%q, true)", p, perm, ok, "secrets.read")
		}
	}
}

func TestCredentialRequestBlockedForSecretsWhenDisallowed(t *testing.T) {
	paths := []string{
		"/api/v1/credentials/cred_1/secret",
		"/api/v1/servers/srv_1/proxy-secret",
		"/api/v1/dns/domains/dom_1/secret",
		"/api/v1/certificates/cert_1/secret",
		"/api/v1/key-assets/ka_1/secret",
		"/api/v1/key-assets/ka_1/files/private_key",
		"/api/v1/settings/runtime/backups/password",
	}
	disallowed := Session{AuthKind: "credential", AllowSecrets: false}
	allowed := Session{AuthKind: "credential", AllowSecrets: true}
	userSess := Session{AuthKind: "session", AllowSecrets: false}

	for _, p := range paths {
		if code, blocked := CredentialRequestBlocked(disallowed, "GET", p); !blocked || code != "credential_scope_restricted" {
			t.Errorf("disallowed credential GET %s: got (%q, %v), want blocked", p, code, blocked)
		}
		if _, blocked := CredentialRequestBlocked(allowed, "GET", p); blocked {
			t.Errorf("allowed credential GET %s should not be blocked", p)
		}
		if _, blocked := CredentialRequestBlocked(userSess, "GET", p); blocked {
			t.Errorf("normal user session GET %s should not be blocked", p)
		}
	}
	if code, blocked := CredentialRequestBlocked(disallowed, "POST", "/api/v1/key-assets/exports"); !blocked || code != "credential_scope_restricted" {
		t.Errorf("disallowed credential POST /api/v1/key-assets/exports: got (%q, %v), want blocked", code, blocked)
	}
}
