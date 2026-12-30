package gatewayauth

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
)

// Handler serves the browser-facing authorization endpoint.
type Handler struct {
	service *Service
}

// Handler returns the HTTP handler for GET Authorize. The bootstrap layer
// registers it directly so it is not wrapped by the generic auth middleware.
func (s *Service) Handler() *Handler {
	return &Handler{service: s}
}

// Authorize is GET /api/v1/gateway-auth/authorize?tx_id=...
func (h *Handler) Authorize(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	txID := strings.TrimSpace(r.URL.Query().Get("tx_id"))
	if txID == "" {
		httpx.Error(w, panelerr.BadRequest("gateway_auth_transaction_required", "Gateway authorization transaction is required"))
		return
	}
	token := ""
	if cookie, err := r.Cookie(SSOCookieName); err == nil {
		token = cookie.Value
	}
	callbackURL, err := h.service.Authorize(r.Context(), txID, token)
	if err != nil {
		var domainErr *panelerr.Error
		if errors.As(err, &domainErr) && domainErr.HTTPStatus == http.StatusUnauthorized {
			redirect := "/login?redirect=" + url.QueryEscape(AuthorizePath+"?tx_id="+txID)
			http.Redirect(w, r, redirect, http.StatusFound)
			return
		}
		httpx.Error(w, err)
		return
	}
	http.Redirect(w, r, callbackURL, http.StatusFound)
}

// RegisterRoutes registers GET Authorize on mux. Callers may also register
// h.Authorize themselves.
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET "+AuthorizePath, h.Authorize)
}
