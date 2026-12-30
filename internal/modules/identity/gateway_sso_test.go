package auth

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestValidateGatewaySSO(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()

	sess, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	info, ok := svc.ValidateGatewaySSO(ctx, sess.Token)
	if !ok {
		t.Fatal("regular session token must validate for gateway SSO")
	}
	if info.UserID == "" || info.UserID != sess.UserID || info.Username != "admin" {
		t.Fatalf("session info = %#v, want user %q", info, sess.UserID)
	}
	if info.Generation == 0 {
		t.Fatal("session info must carry the user generation")
	}
	if info.ExpiresAt.Unix() != sess.ExpiresAt.Unix() || info.ExpiresAt.IsZero() {
		t.Fatalf("expiresAt = %v, want %v", info.ExpiresAt, sess.ExpiresAt)
	}
	if !sess.MustChangePassword {
		t.Fatal("builtin admin should still require a password change for this test")
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, ""); ok {
		t.Fatal("empty token must not validate")
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, "not-a-token"); ok {
		t.Fatal("malformed token must not validate")
	}

	user, err := svc.accountByID(ctx, sess.UserID)
	if err != nil {
		t.Fatalf("account: %v", err)
	}
	keyGen, err := svc.keyGeneration(ctx)
	if err != nil {
		t.Fatalf("key generation: %v", err)
	}
	expiredToken, err := svc.signJWT(user.ID, keyGen, user.Generation, time.Now().UTC().Add(-time.Minute))
	if err != nil {
		t.Fatalf("sign expired: %v", err)
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, expiredToken); ok {
		t.Fatal("expired session token must not validate")
	}
	wrongUserGen, err := svc.signJWT(user.ID, keyGen, user.Generation+1, time.Now().UTC().Add(time.Hour))
	if err != nil {
		t.Fatalf("sign wrong user generation: %v", err)
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, wrongUserGen); ok {
		t.Fatal("token with stale user generation must not validate")
	}
	wrongKeyGen, err := svc.signJWT(user.ID, keyGen+1, user.Generation, time.Now().UTC().Add(time.Hour))
	if err != nil {
		t.Fatalf("sign wrong key generation: %v", err)
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, wrongKeyGen); ok {
		t.Fatal("token with stale key generation must not validate")
	}

	// Temporary access credentials are never accepted as gateway SSO, even
	// when the credential itself is valid.
	if _, err := svc.UpdateAccount(ctx, sess.UserID, AccountUpdate{
		CurrentPassword: "admin", Username: "admin", NewPassword: "new-admin-pass-123",
	}); err != nil {
		t.Fatalf("update account: %v", err)
	}
	sess, err = svc.Login(ctx, "admin", "new-admin-pass-123")
	if err != nil {
		t.Fatalf("relogin: %v", err)
	}
	cred, err := svc.CreateAccessCredential(ctx, sess.UserID, AccessCredentialCreateInput{
		Note: "gateway-test", ExpiresInSeconds: 600, Scope: "readwrite", AllowManagement: false,
	})
	if err != nil {
		t.Fatalf("create credential: %v", err)
	}
	if strings.HasPrefix(cred.Token, credentialTokenPrefix) == false {
		t.Fatalf("expected credential prefix token, got %q", cred.Token)
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, cred.Token); ok {
		t.Fatal("temporary credential must not validate as gateway SSO")
	}
	if _, ok := svc.Validate(ctx, cred.Token); !ok {
		t.Fatal("credential should still validate for ordinary API use")
	}

	if err := svc.Logout(ctx, sess.UserID); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if _, ok := svc.ValidateGatewaySSO(ctx, sess.Token); ok {
		t.Fatal("logged-out session must not validate for gateway SSO")
	}
}

func TestSessionLifecycleHookRunsAfterCommit(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	adminSess, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	operatorID := createTestUser(t, svc, "operator", "operator-password", "servers.view")

	type call struct {
		userID string
		all    bool
	}
	var calls []call
	var observedGeneration int64
	var observedAllGeneration int64
	svc.sessionLifecycleHook = func(ctx context.Context, userID string, all bool) error {
		calls = append(calls, call{userID: userID, all: all})
		if all {
			generation, err := svc.loadKeyGeneration(ctx)
			if err != nil {
				t.Errorf("load key generation in hook: %v", err)
			}
			observedAllGeneration = generation
		} else if userID != "" {
			var generation int64
			if err := svc.db.QueryRowContext(ctx, `SELECT generation FROM users WHERE id = ?`, userID).Scan(&generation); err != nil && !errors.Is(err, sql.ErrNoRows) {
				t.Errorf("read generation in hook: %v", err)
			} else if err == nil {
				observedGeneration = generation
			}
		}
		return nil
	}

	operatorSess, err := svc.Login(ctx, "operator", "operator-password")
	if err != nil {
		t.Fatalf("operator login: %v", err)
	}
	if err := svc.Logout(ctx, operatorID); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if len(calls) != 1 || calls[0].userID != operatorID || calls[0].all {
		t.Fatalf("logout hook calls = %#v", calls)
	}
	if observedGeneration <= 1 {
		t.Fatalf("hook must observe the bumped generation after commit, got %d", observedGeneration)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("logout must invalidate the session")
	}

	operatorSess, err = svc.Login(ctx, "operator", "operator-password")
	if err != nil {
		t.Fatalf("operator relogin: %v", err)
	}
	result, err := svc.UpdateAccount(ctx, operatorID, AccountUpdate{
		CurrentPassword: "operator-password", Username: "operator", DisplayName: "Operator Renamed",
	})
	if err != nil {
		t.Fatalf("update account: %v", err)
	}
	if !result.MustRelogin {
		t.Fatal("update account must require relogin")
	}
	if len(calls) != 2 || calls[1].userID != operatorID || calls[1].all {
		t.Fatalf("update account hook calls = %#v", calls)
	}
	if observedGeneration <= 2 {
		t.Fatalf("update account hook must observe bumped generation, got %d", observedGeneration)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("update account must invalidate the session")
	}

	operatorSess, err = svc.Login(ctx, "operator", "operator-password")
	if err != nil {
		t.Fatalf("operator relogin after account update: %v", err)
	}
	displayName := "Operator Two"
	if _, err := svc.UpdateUser(ctx, adminSess.UserID, operatorID, UserUpdateInput{DisplayName: &displayName}); err != nil {
		t.Fatalf("update user display name: %v", err)
	}
	if len(calls) != 2 {
		t.Fatalf("non-disabling UpdateUser must not call the lifecycle hook: %#v", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); !ok {
		t.Fatal("display-name-only update must keep the session valid")
	}

	if err := svc.ResetUserPassword(ctx, operatorID, "reset-password-123"); err != nil {
		t.Fatalf("reset password: %v", err)
	}
	if len(calls) != 3 || calls[2].userID != operatorID || calls[2].all {
		t.Fatalf("reset password hook calls = %#v", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("password reset must invalidate the session")
	}

	operatorSess, err = svc.Login(ctx, "operator", "reset-password-123")
	if err != nil {
		t.Fatalf("login after reset: %v", err)
	}
	if err := svc.ForceUserLogout(ctx, operatorID); err != nil {
		t.Fatalf("force logout: %v", err)
	}
	if len(calls) != 4 || calls[3].userID != operatorID || calls[3].all {
		t.Fatalf("force logout hook calls = %#v", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("force logout must invalidate the session")
	}

	operatorSess, err = svc.Login(ctx, "operator", "reset-password-123")
	if err != nil {
		t.Fatalf("login before disable: %v", err)
	}
	disabled := "disabled"
	if _, err := svc.UpdateUser(ctx, adminSess.UserID, operatorID, UserUpdateInput{Status: &disabled}); err != nil {
		t.Fatalf("disable user: %v", err)
	}
	if len(calls) != 5 || calls[4].userID != operatorID || calls[4].all {
		t.Fatalf("disable user hook calls = %#v", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("disabling a user must invalidate the session")
	}

	keyGenerationBefore, err := svc.loadKeyGeneration(ctx)
	if err != nil {
		t.Fatalf("key generation before secret update: %v", err)
	}
	if err := svc.UpdateJWTSecret(ctx); err != nil {
		t.Fatalf("update jwt secret: %v", err)
	}
	if len(calls) != 6 || calls[5].userID != "" || !calls[5].all {
		t.Fatalf("jwt secret hook calls = %#v", calls)
	}
	if observedAllGeneration != keyGenerationBefore+1 {
		t.Fatalf("update jwt secret hook must observe bumped key generation %d, got %d", keyGenerationBefore+1, observedAllGeneration)
	}
	if _, ok := svc.Validate(ctx, adminSess.Token); ok {
		t.Fatal("updating the JWT secret must invalidate all sessions")
	}

	if err := svc.DeleteUser(ctx, adminSess.UserID, operatorID); err != nil {
		t.Fatalf("delete user: %v", err)
	}
	if len(calls) != 7 || calls[6].userID != operatorID || calls[6].all {
		t.Fatalf("delete user hook calls = %#v", calls)
	}
}

func TestSessionLifecycleHookFailureReturnsErrorAfterCommit(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	adminSess, err := svc.Login(ctx, "admin", "admin")
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	if _, err := svc.UpdateAccount(ctx, adminSess.UserID, AccountUpdate{
		CurrentPassword: "admin", Username: "admin", NewPassword: "new-admin-pass-123",
	}); err != nil {
		t.Fatalf("initial admin password change: %v", err)
	}
	adminSess, err = svc.Login(ctx, "admin", "new-admin-pass-123")
	if err != nil {
		t.Fatalf("admin relogin: %v", err)
	}
	hookErr := errors.New("gateway token revocation unavailable")
	var calls int
	svc.sessionLifecycleHook = func(context.Context, string, bool) error {
		calls++
		return hookErr
	}
	operatorID := createTestUser(t, svc, "operator", "operator-password", "servers.view")
	operatorSess, err := svc.Login(ctx, "operator", "operator-password")
	if err != nil {
		t.Fatalf("operator login: %v", err)
	}

	if err := svc.Logout(ctx, operatorID); !errors.Is(err, hookErr) {
		t.Fatalf("logout hook failure = %v, want hook error", err)
	}
	if calls != 1 {
		t.Fatalf("logout hook calls = %d, want 1", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("logout commit must still invalidate the session when the hook fails")
	}

	operatorSess, err = svc.Login(ctx, "operator", "operator-password")
	if err != nil {
		t.Fatalf("operator relogin: %v", err)
	}
	result, err := svc.UpdateAccount(ctx, operatorID, AccountUpdate{
		CurrentPassword: "operator-password", Username: "operator", NewPassword: "changed-password-123",
	})
	if !errors.Is(err, hookErr) {
		t.Fatalf("update account hook failure = %v, want hook error", err)
	}
	if !result.MustRelogin {
		t.Fatal("update account result should still report mustRelogin after committed change")
	}
	if calls != 2 {
		t.Fatalf("update account hook calls = %d, want 2", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("update account commit must still invalidate the session")
	}
	operatorSess, err = svc.Login(ctx, "operator", "changed-password-123")
	if err != nil {
		t.Fatalf("new password should be committed despite hook failure: %v", err)
	}

	if err := svc.ResetUserPassword(ctx, operatorID, "another-password-123"); !errors.Is(err, hookErr) {
		t.Fatalf("reset password hook failure = %v, want hook error", err)
	}
	if calls != 3 {
		t.Fatalf("reset password hook calls = %d, want 3", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("password reset commit must still invalidate the session")
	}
	operatorSess, err = svc.Login(ctx, "operator", "another-password-123")
	if err != nil {
		t.Fatalf("new reset password should be committed despite hook failure: %v", err)
	}

	if err := svc.ForceUserLogout(ctx, operatorID); !errors.Is(err, hookErr) {
		t.Fatalf("force logout hook failure = %v, want hook error", err)
	}
	if calls != 4 {
		t.Fatalf("force logout hook calls = %d, want 4", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("force logout commit must still invalidate the session")
	}
	if err := svc.ForceUserLogout(ctx, "usr_missing"); err == nil {
		t.Fatal("force logout of a missing user must fail")
	}
	if calls != 4 {
		t.Fatalf("failed force logout must not invoke the hook, calls = %d", calls)
	}

	operatorSess, err = svc.Login(ctx, "operator", "another-password-123")
	if err != nil {
		t.Fatalf("login before disable: %v", err)
	}
	disabled := "disabled"
	if _, err := svc.UpdateUser(ctx, adminSess.UserID, operatorID, UserUpdateInput{Status: &disabled}); !errors.Is(err, hookErr) {
		t.Fatalf("disable user hook failure = %v, want hook error", err)
	}
	if calls != 5 {
		t.Fatalf("disable user hook calls = %d, want 5", calls)
	}
	if _, ok := svc.Validate(ctx, operatorSess.Token); ok {
		t.Fatal("disable commit must still invalidate the session")
	}
	view, err := svc.GetUser(ctx, operatorID)
	if err != nil {
		t.Fatalf("get disabled user: %v", err)
	}
	if view.Status != "disabled" {
		t.Fatalf("user status = %q, want disabled", view.Status)
	}

	keyGenerationBefore, err := svc.loadKeyGeneration(ctx)
	if err != nil {
		t.Fatalf("key generation: %v", err)
	}
	if err := svc.UpdateJWTSecret(ctx); !errors.Is(err, hookErr) {
		t.Fatalf("update jwt secret hook failure = %v, want hook error", err)
	}
	if calls != 6 {
		t.Fatalf("update jwt secret hook calls = %d, want 6", calls)
	}
	if _, ok := svc.Validate(ctx, adminSess.Token); ok {
		t.Fatal("JWT secret commit must still invalidate all sessions")
	}
	keyGenerationAfter, err := svc.loadKeyGeneration(ctx)
	if err != nil {
		t.Fatalf("key generation after: %v", err)
	}
	if keyGenerationAfter != keyGenerationBefore+1 {
		t.Fatalf("key generation = %d, want %d", keyGenerationAfter, keyGenerationBefore+1)
	}

}
