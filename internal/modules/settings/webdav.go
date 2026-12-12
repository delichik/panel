package settings

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"strconv"
	"strings"

	"golang.org/x/crypto/bcrypt"

	panelerr "panel/internal/platform/errors"
)

const (
	RuntimeSettingWebDAVEnabled      = "webdav.enabled"
	RuntimeSettingWebDAVUsername     = "webdav.username"
	RuntimeSettingWebDAVPasswordHash = "webdav.passwordHash"
	RuntimeSettingWebDAVMounts       = "webdav.mounts"

	// Legacy keys from before WebDAV was separated from backups; read-only
	// fallback during load so existing alpha installations migrate seamlessly.
	legacyRuntimeSettingBackupWebDAVEnabled      = "backup.webdavEnabled"
	legacyRuntimeSettingBackupWebDAVUsername     = "backup.webdavUsername"
	legacyRuntimeSettingBackupWebDAVPasswordHash = "backup.webdavPasswordHash"

	DefaultWebDAVUsername = "webdav"
	WebDAVEndpointPrefix  = "/webdav/"
	WebDAVMountBackups    = "backups"
)

// RuntimeWebDAVMount describes one read-only mount source exposed under /webdav/.
type RuntimeWebDAVMount struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	ReadOnly bool   `json:"readOnly"`
	Enabled  bool   `json:"enabled"`
}

// RuntimeWebDAVSettings is the runtime configuration for the independent WebDAV
// service (GET /api/v1/settings/runtime -> webdav). Password hashes are never
// serialized; only passwordConfigured is exposed.
type RuntimeWebDAVSettings struct {
	Enabled            bool                 `json:"enabled"`
	Endpoint           string               `json:"endpoint"`
	Username           string               `json:"username"`
	PasswordConfigured bool                 `json:"passwordConfigured"`
	Mounts             []RuntimeWebDAVMount `json:"mounts"`
}

// RuntimeWebDAVMountUpdate updates the enabled state of a registered mount source.
type RuntimeWebDAVMountUpdate struct {
	ID      string `json:"id"`
	Enabled bool   `json:"enabled"`
}

// RuntimeWebDAVUpdate is the payload for PUT /api/v1/settings/runtime/webdav.
// Pointer semantics: nil preserves the current value; non-nil replaces it.
type RuntimeWebDAVUpdate struct {
	Enabled  *bool                       `json:"enabled"`
	Username *string                     `json:"username"`
	Password *string                     `json:"password,omitempty"`
	Mounts   *[]RuntimeWebDAVMountUpdate `json:"mounts,omitempty"`
}

func defaultWebDAVMounts() []RuntimeWebDAVMount {
	return []RuntimeWebDAVMount{
		{
			ID:       WebDAVMountBackups,
			Path:     WebDAVEndpointPrefix + WebDAVMountBackups + "/",
			ReadOnly: true,
			Enabled:  true,
		},
	}
}

func defaultWebDAVSettings() RuntimeWebDAVSettings {
	return RuntimeWebDAVSettings{
		Enabled:  false,
		Endpoint: WebDAVEndpointPrefix,
		Username: DefaultWebDAVUsername,
		Mounts:   defaultWebDAVMounts(),
	}
}

func cloneWebDAVSettings(in RuntimeWebDAVSettings) RuntimeWebDAVSettings {
	mounts := make([]RuntimeWebDAVMount, len(in.Mounts))
	copy(mounts, in.Mounts)
	if len(mounts) == 0 {
		mounts = defaultWebDAVMounts()
	}
	endpoint := in.Endpoint
	if endpoint == "" {
		endpoint = WebDAVEndpointPrefix
	}
	return RuntimeWebDAVSettings{
		Enabled:            in.Enabled,
		Endpoint:           endpoint,
		Username:           in.Username,
		PasswordConfigured: in.PasswordConfigured,
		Mounts:             mounts,
	}
}

func applyWebDAVMountStates(mounts []RuntimeWebDAVMount, rawJSON string) []RuntimeWebDAVMount {
	out := make([]RuntimeWebDAVMount, len(mounts))
	copy(out, mounts)
	trimmed := strings.TrimSpace(rawJSON)
	if trimmed == "" {
		return out
	}
	var states map[string]bool
	if err := json.Unmarshal([]byte(trimmed), &states); err != nil {
		return out
	}
	for i := range out {
		if enabled, ok := states[out[i].ID]; ok {
			out[i].Enabled = enabled
		}
	}
	return out
}

func encodeWebDAVMountStates(mounts []RuntimeWebDAVMount) string {
	states := make(map[string]bool, len(mounts))
	for _, m := range mounts {
		states[m.ID] = m.Enabled
	}
	encoded, err := json.Marshal(states)
	if err != nil {
		return "{}"
	}
	return string(encoded)
}

func validateWebDAVSettings(w RuntimeWebDAVSettings) error {
	if w.Enabled {
		if strings.TrimSpace(w.Username) == "" {
			return panelerr.Validation("invalid_webdav_username", "WebDAV username is required when WebDAV is enabled")
		}
		if !w.PasswordConfigured {
			return panelerr.Validation("webdav_password_required", "WebDAV password must be configured before enabling WebDAV")
		}
	}
	return nil
}

// UpdateWebDAV writes the independent WebDAV settings partition
// (PUT /api/v1/settings/runtime/webdav).
func (s *Service) UpdateWebDAV(ctx context.Context, input RuntimeWebDAVUpdate) (RuntimeSettings, error) {
	s.mu.RLock()
	current := s.rt
	passwordHash := s.webdavPasswordHash
	s.mu.RUnlock()

	next := cloneWebDAVSettings(current.WebDAV)
	values := map[string]string{}

	if input.Enabled != nil {
		next.Enabled = *input.Enabled
	}
	if input.Username != nil {
		next.Username = strings.TrimSpace(*input.Username)
	}
	if input.Password != nil {
		pw := *input.Password
		if strings.TrimSpace(pw) != "" {
			if len(pw) < 8 {
				return RuntimeSettings{}, panelerr.Validation("invalid_webdav_password", "WebDAV password must be at least 8 characters")
			}
			hashed, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost)
			if err != nil {
				return RuntimeSettings{}, err
			}
			passwordHash = string(hashed)
			next.PasswordConfigured = true
		}
	}
	if input.Mounts != nil {
		indexByID := make(map[string]int, len(next.Mounts))
		for i, m := range next.Mounts {
			indexByID[m.ID] = i
		}
		for _, upd := range *input.Mounts {
			id := strings.TrimSpace(upd.ID)
			idx, ok := indexByID[id]
			if !ok {
				return RuntimeSettings{}, panelerr.Validation("invalid_webdav_mount", "Unknown WebDAV mount source")
			}
			next.Mounts[idx].Enabled = upd.Enabled
		}
	}

	if err := validateWebDAVSettings(next); err != nil {
		return RuntimeSettings{}, err
	}

	values[RuntimeSettingWebDAVEnabled] = strconv.FormatBool(next.Enabled)
	values[RuntimeSettingWebDAVUsername] = next.Username
	values[RuntimeSettingWebDAVMounts] = encodeWebDAVMountStates(next.Mounts)
	if passwordHash != "" {
		values[RuntimeSettingWebDAVPasswordHash] = passwordHash
	}

	if err := s.saveValues(ctx, values); err != nil {
		return RuntimeSettings{}, err
	}

	s.mu.Lock()
	s.rt.WebDAV = cloneWebDAVSettings(next)
	s.webdavPasswordHash = passwordHash
	s.mu.Unlock()
	return s.Runtime(), nil
}

// WebDAVEnabled reports whether the standalone WebDAV endpoint is enabled.
func (s *Service) WebDAVEnabled() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.rt.WebDAV.Enabled
}

// WebDAVMountEnabled reports whether the named mount source is enabled.
func (s *Service) WebDAVMountEnabled(id string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, m := range s.rt.WebDAV.Mounts {
		if m.ID == id {
			return m.Enabled
		}
	}
	return false
}

// VerifyWebDAVCredentials verifies HTTP Basic Auth credentials for WebDAV.
func (s *Service) VerifyWebDAVCredentials(username, password string) bool {
	s.mu.RLock()
	enabled := s.rt.WebDAV.Enabled
	expectedUser := strings.TrimSpace(s.rt.WebDAV.Username)
	hash := strings.TrimSpace(s.webdavPasswordHash)
	s.mu.RUnlock()
	if !enabled || expectedUser == "" || hash == "" {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(username), []byte(expectedUser)) != 1 {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}
