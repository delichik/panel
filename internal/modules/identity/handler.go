package auth

import (
	"net"
	"net/http"
	"strings"
	"time"

	"panel/internal/modules/gatewayauth"
	httpx "panel/internal/platform/http"
)

const bearerPrefix = "Bearer "

type Handler struct {
	service *Service
}

func NewHandler(service *Service) *Handler {
	return &Handler{service: service}
}

func (h *Handler) Login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username   string `json:"username"`
		Password   string `json:"password"`
		Credential string `json:"credential"`
	}
	if !httpx.Decode(w, r, &req) {
		return
	}
	var (
		sess Session
		err  error
	)
	if strings.TrimSpace(req.Credential) != "" {
		sess, err = h.service.LoginWithCredentialFrom(r.Context(), req.Credential, clientIP(r))
	} else {
		sess, err = h.service.LoginFrom(r.Context(), req.Username, req.Password, clientIP(r))
	}
	if err != nil {
		httpx.Error(w, err)
		return
	}
	if sess.AuthKind == "session" {
		setGatewaySSOCookie(w, sess.Token)
	}
	httpx.JSON(w, http.StatusOK, sessionPayload(sess, true))
}

func (h *Handler) Logout(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	if sess.AuthKind == "credential" {
		httpx.Error(w, panelErrCredentialRestricted())
		return
	}
	if err := h.service.Logout(r.Context(), sess.UserID); err != nil {
		httpx.Error(w, err)
		return
	}
	clearGatewaySSOCookie(w)
	httpx.JSON(w, http.StatusOK, map[string]any{"authenticated": false})
}

func (h *Handler) Session(w http.ResponseWriter, r *http.Request) {
	token := bearerToken(r)
	if token == "" {
		httpx.JSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	sess, ok := h.service.Validate(r.Context(), token)
	if !ok {
		httpx.JSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	// Existing sessions predate the gateway SSO cookie, and the SPA stores its
	// bearer token in localStorage rather than a readable cookie. Refresh the
	// path-scoped SSO cookie whenever a valid regular session is restored so an
	// already signed-in user can continue to gateway authorization without
	// seeing a second sign-in form. Temporary credentials never receive it.
	if sess.AuthKind == "session" {
		setGatewaySSOCookie(w, token)
	}
	httpx.JSON(w, http.StatusOK, sessionPayload(sess, true))
}

func (h *Handler) UpdateAccount(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	if sess.AuthKind == "credential" {
		httpx.Error(w, panelErrCredentialRestricted())
		return
	}
	var req AccountUpdate
	if !httpx.Decode(w, r, &req) {
		return
	}
	result, err := h.service.UpdateAccount(r.Context(), sess.UserID, req)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	clearGatewaySSOCookie(w)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"authenticated": false,
		"mustRelogin":   result.MustRelogin,
	})
}

func (h *Handler) UpdateJWTSecret(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	if sess.AuthKind == "credential" {
		httpx.Error(w, panelErrCredentialRestricted())
		return
	}
	if err := h.service.UpdateJWTSecret(r.Context()); err != nil {
		httpx.Error(w, err)
		return
	}
	clearGatewaySSOCookie(w)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"authenticated": false,
		"mustRelogin":   true,
	})
}

// SetupStatus reports whether the first-run initialization UI is required.
func (h *Handler) SetupStatus(w http.ResponseWriter, r *http.Request) {
	required, err := h.service.SetupRequired(r.Context())
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"required": required})
}

// Setup creates the single built-in administrator on a fresh installation.
func (h *Handler) Setup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !httpx.Decode(w, r, &req) {
		return
	}
	if _, err := h.service.CreateInitialAdmin(r.Context(), req.Username, req.Password); err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"created": true})
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil || host == "" {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return host
}

func bearerToken(r *http.Request) string {
	header := r.Header.Get("Authorization")
	if len(header) <= len(bearerPrefix) || header[:len(bearerPrefix)] != bearerPrefix {
		return ""
	}
	return header[len(bearerPrefix):]
}

// setGatewaySSOCookie issues the host-only SSO cookie used by the gateway
// authorize endpoint. Temporary access credentials never receive this cookie.
func setGatewaySSOCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     gatewayauth.SSOCookieName,
		Value:    token,
		Path:     gatewayauth.SSOCookiePath,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

// clearGatewaySSOCookie expires the SSO cookie with the same Path attributes.
// MaxAge -1 serializes as "Max-Age=0".
func clearGatewaySSOCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     gatewayauth.SSOCookieName,
		Value:    "",
		Path:     gatewayauth.SSOCookiePath,
		MaxAge:   -1,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

func sessionPayload(sess Session, authenticated bool) map[string]any {
	roles := make([]RoleRef, 0, len(sess.Roles))
	roles = append(roles, sess.Roles...)
	permissions := make([]string, 0, len(sess.Permissions))
	permissions = append(permissions, sess.Permissions...)
	payload := map[string]any{
		"authenticated":      authenticated,
		"token":              sess.Token,
		"username":           sess.Username,
		"mustChangePassword": sess.MustChangePassword,
		"authKind":           sess.AuthKind,
		"user": map[string]any{
			"id":             sess.UserID,
			"username":       sess.Username,
			"displayName":    sess.DisplayName,
			"isBuiltinAdmin": sess.IsBuiltinAdmin,
		},
		"roles":       roles,
		"permissions": permissions,
	}
	if !sess.ExpiresAt.IsZero() {
		payload["expiresAt"] = sess.ExpiresAt.UTC().Format(time.RFC3339)
	}
	if sess.CredentialID != "" {
		payload["credentialId"] = sess.CredentialID
		payload["credentialScope"] = sess.CredentialScope
		payload["allowManagement"] = sess.AllowManagement
		payload["allowSecrets"] = sess.AllowSecrets
	}
	return payload
}
