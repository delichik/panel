package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"net/http"
	"strings"
	"time"

	"panel/internal/modules/gatewayauth"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
	id "panel/internal/platform/identity"
)

const (
	serviceTokenPrefix        = "smk_"
	serviceTokenMinTTLSeconds = 60
	serviceTokenMaxTTLSeconds = 30 * 24 * 60 * 60
	serviceTokenNoteMaxLength = 200
	serviceTokenMaxActiveUser = 50
)

// ServiceTokenView is a service-token list item without the secret value.
type ServiceTokenView struct {
	ID             string     `json:"id"`
	Note           string     `json:"note"`
	Domain         string     `json:"domain"`
	TokenPrefix    string     `json:"tokenPrefix"`
	Username       string     `json:"username,omitempty"`
	DisplayName    string     `json:"displayName,omitempty"`
	Status         string     `json:"status"`
	LongTerm       bool       `json:"longTerm"`
	EntryAvailable bool       `json:"entryAvailable"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
	RevokedAt      *time.Time `json:"revokedAt,omitempty"`
	LastUsedAt     *time.Time `json:"lastUsedAt,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
}

// ServiceTokenCreated is returned once at creation and carries the raw token.
type ServiceTokenCreated struct {
	ServiceTokenView
	Token string `json:"token"`
}

// ServiceTokenCreateInput creates a token bound to one protected entrance.
type ServiceTokenCreateInput struct {
	Note             string `json:"note"`
	Domain           string `json:"domain"`
	LongTerm         bool   `json:"longTerm"`
	ExpiresInSeconds int    `json:"expiresInSeconds,omitempty"`
}

// SetServiceTokenEntries injects the protected-entry source.
func (s *Service) SetServiceTokenEntries(source gatewayauth.ServiceTokenEntrySource) {
	if s == nil {
		return
	}
	s.serviceTokenEntries = source
}

func (s *Service) serviceTokenEntryDomains(ctx context.Context) (map[string]struct{}, error) {
	if s == nil || s.serviceTokenEntries == nil {
		return nil, nil
	}
	entries, err := s.serviceTokenEntries.GatewayServiceTokenEntries(ctx)
	if err != nil {
		return nil, err
	}
	out := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		domain := strings.ToLower(strings.TrimSpace(entry.Domain))
		if domain != "" {
			out[domain] = struct{}{}
		}
	}
	return out, nil
}

// ListServiceTokens returns the caller's service tokens.
func (s *Service) ListServiceTokens(ctx context.Context, userID string) ([]ServiceTokenView, error) {
	user, err := s.accountByID(ctx, userID)
	if err != nil {
		return nil, err
	}
	available, err := s.serviceTokenEntryDomains(ctx)
	if err != nil {
		return nil, err
	}
	var rows []models.GatewayAuthServiceToken
	if err := orm.New(s.db).From("gateway_auth_service_tokens").Where("user_id = ?", user.ID).OrderBy("created_at DESC").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := make([]ServiceTokenView, 0, len(rows))
	now := time.Now().UTC()
	for _, row := range rows {
		out = append(out, serviceTokenView(row, user, available, now))
	}
	return out, nil
}

func serviceTokenView(row models.GatewayAuthServiceToken, user account, available map[string]struct{}, now time.Time) ServiceTokenView {
	status := "active"
	if row.RevokedAt != nil {
		status = "revoked"
	} else if row.ExpiresAt != nil && !now.Before(*row.ExpiresAt) {
		status = "expired"
	}
	entryAvailable := true
	if available != nil {
		_, entryAvailable = available[row.Domain]
	}
	return ServiceTokenView{
		ID:             row.ID,
		Note:           row.Note,
		Domain:         row.Domain,
		TokenPrefix:    row.TokenPrefix,
		Username:       user.Username,
		DisplayName:    user.DisplayName,
		Status:         status,
		LongTerm:       row.ExpiresAt == nil,
		EntryAvailable: entryAvailable,
		ExpiresAt:      row.ExpiresAt,
		RevokedAt:      row.RevokedAt,
		LastUsedAt:     row.LastUsedAt,
		CreatedAt:      row.CreatedAt,
	}
}

// CreateServiceToken creates a long-term or temporary single-entry token.
func (s *Service) CreateServiceToken(ctx context.Context, userID string, input ServiceTokenCreateInput) (ServiceTokenCreated, error) {
	note := strings.TrimSpace(input.Note)
	if len([]rune(note)) > serviceTokenNoteMaxLength {
		return ServiceTokenCreated{}, panelerr.Validation("invalid_service_token_note", "Service token note must be at most 200 characters")
	}
	domain := strings.ToLower(strings.TrimSpace(input.Domain))
	if domain == "" {
		return ServiceTokenCreated{}, panelerr.Validation("service_token_entry_required", "Select a protected entrance")
	}
	available, err := s.serviceTokenEntryDomains(ctx)
	if err != nil {
		return ServiceTokenCreated{}, err
	}
	if available == nil {
		return ServiceTokenCreated{}, panelerr.Validation("service_token_entries_unavailable", "Protected entrances are unavailable")
	}
	if _, ok := available[domain]; !ok {
		return ServiceTokenCreated{}, panelerr.Validation("service_token_entry_invalid", "The selected entrance is not protected by gateway authentication")
	}
	var expiresAt *time.Time
	if !input.LongTerm {
		if input.ExpiresInSeconds < serviceTokenMinTTLSeconds || input.ExpiresInSeconds > serviceTokenMaxTTLSeconds {
			return ServiceTokenCreated{}, panelerr.Validation("invalid_service_token_expiry", "Service token expiry must be between 60 seconds and 30 days")
		}
		value := time.Now().UTC().Add(time.Duration(input.ExpiresInSeconds) * time.Second)
		expiresAt = &value
	}
	user, err := s.accountByID(ctx, userID)
	if err != nil {
		return ServiceTokenCreated{}, err
	}
	active, err := orm.New(s.db).From("gateway_auth_service_tokens").
		Where("user_id = ?", user.ID).Where("revoked_at IS NULL").
		Where("(expires_at IS NULL OR expires_at > ?)", time.Now().UTC()).
		Count(ctx)
	if err != nil {
		return ServiceTokenCreated{}, err
	}
	if active >= serviceTokenMaxActiveUser {
		return ServiceTokenCreated{}, panelerr.Validation("service_token_limit_reached", "Too many active service tokens")
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return ServiceTokenCreated{}, err
	}
	tokenID := id.New("svc")
	token := serviceTokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	now := time.Now().UTC()
	row := models.GatewayAuthServiceToken{
		ID: tokenID, UserID: user.ID, Note: note, Domain: domain,
		TokenHash: sha256Hex(token), TokenPrefix: token[:12],
		ExpiresAt: expiresAt, CreatedAt: now, UpdatedAt: now,
	}
	if err := orm.New(s.db).Insert(ctx, &row); err != nil {
		return ServiceTokenCreated{}, err
	}
	availableSet := map[string]struct{}{domain: {}}
	return ServiceTokenCreated{
		ServiceTokenView: serviceTokenView(row, user, availableSet, now),
		Token:            token,
	}, nil
}

// RevokeServiceToken revokes one token owned by userID.
func (s *Service) RevokeServiceToken(ctx context.Context, userID, tokenID string) error {
	tokenID = strings.TrimSpace(tokenID)
	if tokenID == "" {
		return panelerr.NotFound("service_token")
	}
	user, err := s.accountByID(ctx, userID)
	if err != nil {
		return err
	}
	var row models.GatewayAuthServiceToken
	if err := orm.New(s.db).From("gateway_auth_service_tokens").
		Where("id = ?", tokenID).Where("user_id = ?", user.ID).First(ctx, &row); err != nil {
		if err == sql.ErrNoRows {
			return panelerr.NotFound("service_token")
		}
		return err
	}
	if row.RevokedAt != nil {
		return nil
	}
	now := time.Now().UTC()
	err = orm.New(s.db).From("gateway_auth_service_tokens").
		Where("id = ?", row.ID).
		UpdateColumns(ctx, map[string]any{
			"revoked_at": now.Format(time.RFC3339Nano), "revoked_by": user.ID, "updated_at": now.Format(time.RFC3339Nano),
		})
	return err
}

// ListServiceTokenEntries returns the protected entrances available for binding.
func (s *Service) ListServiceTokenEntries(ctx context.Context) ([]gatewayauth.ServiceTokenEntry, error) {
	if s == nil || s.serviceTokenEntries == nil {
		return []gatewayauth.ServiceTokenEntry{}, nil
	}
	return s.serviceTokenEntries.GatewayServiceTokenEntries(ctx)
}

func (h *Handler) ListServiceTokens(w http.ResponseWriter, r *http.Request) {
	session := FromContext(r.Context())
	items, err := h.service.ListServiceTokens(r.Context(), session.UserID)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) ListServiceTokenEntries(w http.ResponseWriter, r *http.Request) {
	items, err := h.service.ListServiceTokenEntries(r.Context())
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) CreateServiceToken(w http.ResponseWriter, r *http.Request) {
	session := FromContext(r.Context())
	if session.AuthKind == "credential" {
		httpx.Error(w, panelErrCredentialRestricted())
		return
	}
	var input ServiceTokenCreateInput
	if !httpx.Decode(w, r, &input) {
		return
	}
	created, err := h.service.CreateServiceToken(r.Context(), session.UserID, input)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, created)
}

func (h *Handler) RevokeServiceToken(w http.ResponseWriter, r *http.Request) {
	session := FromContext(r.Context())
	if session.AuthKind == "credential" {
		httpx.Error(w, panelErrCredentialRestricted())
		return
	}
	if err := h.service.RevokeServiceToken(r.Context(), session.UserID, r.PathValue("id")); err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"revoked": true})
}
