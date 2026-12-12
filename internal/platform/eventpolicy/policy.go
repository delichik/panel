// Package eventpolicy holds the authoritative process event catalog, level
// ordering, and in-memory runtime policy for per-event level overrides and
// notification threshold filtering.
//
// It intentionally depends only on the Go standard library so low-level
// platform packages (logging, notifications) and domain modules (settings,
// tasks, orchestrator) can share it without import cycles or database coupling.
package eventpolicy

import (
	"maps"
	"strings"
	"sync"
)

const (
	LevelDebug = "debug"
	LevelInfo  = "info"
	LevelWarn  = "warn"
	LevelError = "error"

	// NotifyOff disables all process event notifications.
	NotifyOff = "off"

	DefaultNotifyMinLevel = LevelInfo
)

// Definition describes one configurable process event in the catalog.
type Definition struct {
	Key          string `json:"key"`
	Group        string `json:"group"`
	DefaultLevel string `json:"defaultLevel"`
	// RespectOverrideOnError is true for single-shot alert/warning events whose
	// emissions always carry HadError=true (or represent a warning condition
	// itself), so a user's explicit level override takes direct effect instead
	// of being clamped back up to warn/error.
	RespectOverrideOnError bool `json:"-"`
}

var catalog = []Definition{
	// Servers (6)
	{Key: "server_agent_check", Group: "servers", DefaultLevel: LevelDebug},
	{Key: "server_info_collect", Group: "servers", DefaultLevel: LevelDebug},
	{Key: "server_restart", Group: "servers", DefaultLevel: LevelWarn},
	{Key: "server_agent_deploy", Group: "servers", DefaultLevel: LevelInfo},
	{Key: "agent_certificate_reset", Group: "servers", DefaultLevel: LevelDebug},
	{Key: "server_cleanup_delete", Group: "servers", DefaultLevel: LevelWarn},

	// Containers & images (5)
	{Key: "image_refresh", Group: "containers", DefaultLevel: LevelDebug},
	{Key: "image_unused_cleanup", Group: "containers", DefaultLevel: LevelDebug},
	{Key: "volume_refresh", Group: "containers", DefaultLevel: LevelDebug},
	{Key: "network_refresh", Group: "containers", DefaultLevel: LevelDebug},
	{Key: "application_image_upgrade", Group: "containers", DefaultLevel: LevelWarn},

	// Packages (2)
	{Key: "package_refresh", Group: "packages", DefaultLevel: LevelDebug},
	{Key: "package_upgrade", Group: "packages", DefaultLevel: LevelWarn},

	// Applications & orchestration (7)
	{Key: "application_deploy", Group: "applications", DefaultLevel: LevelInfo},
	{Key: "application_image_check", Group: "applications", DefaultLevel: LevelDebug},
	{Key: "application_planning", Group: "applications", DefaultLevel: LevelInfo},
	{Key: "application_disabled", Group: "applications", DefaultLevel: LevelError, RespectOverrideOnError: true},
	{Key: "application_execution_evidence", Group: "applications", DefaultLevel: LevelDebug, RespectOverrideOnError: true},
	{Key: "application_manual_verification", Group: "applications", DefaultLevel: LevelDebug},
	{Key: "orchestrator_observation_rejected", Group: "applications", DefaultLevel: LevelError, RespectOverrideOnError: true},

	// Facilities (4)
	{Key: "dns_proxy_records_sync", Group: "facilities", DefaultLevel: LevelInfo},
	{Key: "storage_share_reconcile", Group: "facilities", DefaultLevel: LevelDebug},
	{Key: "facility_reverse_proxy_image_check", Group: "facilities", DefaultLevel: LevelDebug},
	{Key: "facility_reverse_proxy_image_update", Group: "facilities", DefaultLevel: LevelInfo},

	// Certificates & key assets (7)
	{Key: "certificate_issue", Group: "certificates", DefaultLevel: LevelInfo},
	{Key: "dns_records_refresh", Group: "certificates", DefaultLevel: LevelDebug},
	{Key: "panel_tls_reconcile", Group: "certificates", DefaultLevel: LevelDebug},
	{Key: "key_asset_tls_reissue", Group: "certificates", DefaultLevel: LevelInfo},
	{Key: "key_asset_ssh_regenerate", Group: "certificates", DefaultLevel: LevelInfo},
	{Key: "key_asset_export", Group: "certificates", DefaultLevel: LevelWarn},
	{Key: "key_asset_import", Group: "certificates", DefaultLevel: LevelWarn},

	// System (2)
	{Key: "auto_update_run", Group: "system", DefaultLevel: LevelDebug},
	{Key: "backup_run", Group: "system", DefaultLevel: LevelWarn},
}

// keyAliases maps variant task types (same event with different scope or
// parameters) and retired legacy task types onto their canonical catalog key
// so runtime resolution and old persisted overrides keep working seamlessly.
var keyAliases = map[string]string{
	// Same event, different scope/parameters
	"application_image_upgrade_selected": "application_image_upgrade",
	"application_image_upgrade_all":      "application_image_upgrade",
	"package_upgrade_selected":           "package_upgrade",
	"package_upgrade_all":                "package_upgrade",
	"package_upgrade_security":           "package_upgrade",
	"certificate_reissue":                "certificate_issue",
	"certificate_renew":                  "certificate_issue",
	"backup_system_run":                  "backup_run",
	"backup_apps_run":                    "backup_run",
	"backup_scheduled_run":               "backup_run",

	// Retired legacy application task types (now handled by application_deploy)
	"application_stop":         "application_deploy",
	"application_restart":      "application_deploy",
	"application_refresh":      "application_deploy",
	"application_image_update": "application_deploy",
}

var catalogIndex = func() map[string]Definition {
	idx := make(map[string]Definition, len(catalog))
	for _, def := range catalog {
		idx[def.Key] = def
	}
	return idx
}()

var (
	policyMu       sync.RWMutex
	notifyMinLevel = DefaultNotifyMinLevel
	levelOverrides = map[string]string{}
)

// Catalog returns a copy of the authoritative event catalog in stable display order.
func Catalog() []Definition {
	out := make([]Definition, len(catalog))
	copy(out, catalog)
	return out
}

// CanonicalKey resolves an event key or variant alias to its canonical catalog key.
func CanonicalKey(key string) string {
	trimmed := strings.TrimSpace(key)
	if canonical, ok := keyAliases[trimmed]; ok {
		return canonical
	}
	return trimmed
}

// Lookup returns the catalog definition for key (including variant aliases).
func Lookup(key string) (Definition, bool) {
	def, ok := catalogIndex[CanonicalKey(key)]
	return def, ok
}

// NormalizeLevel validates and normalizes an event level (debug|info|warn|error).
// "warning" is accepted as an alias and normalized to "warn".
func NormalizeLevel(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case LevelDebug:
		return LevelDebug, true
	case LevelInfo:
		return LevelInfo, true
	case LevelWarn, "warning":
		return LevelWarn, true
	case LevelError:
		return LevelError, true
	default:
		return "", false
	}
}

// NormalizeNotifyMinLevel validates and normalizes a notification threshold
// (debug|info|warn|error|off). "warning" is normalized to "warn".
func NormalizeNotifyMinLevel(raw string) (string, bool) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == NotifyOff {
		return NotifyOff, true
	}
	return NormalizeLevel(trimmed)
}

// LevelRank returns the numeric severity rank for comparison.
// Unknown/empty levels default to info (1) to match legacy notification semantics.
func LevelRank(level string) int {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case LevelDebug:
		return 0
	case LevelInfo:
		return 1
	case LevelWarn, "warning":
		return 2
	case LevelError:
		return 3
	case NotifyOff:
		return 4
	default:
		return 1
	}
}

// SanitizeOverrides returns a normalized copy of overrides containing only
// valid catalog keys whose level differs from the catalog default.
func SanitizeOverrides(raw map[string]string) map[string]string {
	out := make(map[string]string)
	for key, value := range raw {
		def, ok := Lookup(key)
		if !ok {
			continue
		}
		level, valid := NormalizeLevel(value)
		if !valid || level == def.DefaultLevel {
			continue
		}
		out[def.Key] = level
	}
	return out
}

// Configure atomically updates the process-wide notification threshold and
// per-event level overrides. Invalid values fall back to safe defaults.
func Configure(minLevel string, overrides map[string]string) {
	normalizedMin, ok := NormalizeNotifyMinLevel(minLevel)
	if !ok {
		normalizedMin = DefaultNotifyMinLevel
	}
	cleaned := SanitizeOverrides(overrides)

	policyMu.Lock()
	notifyMinLevel = normalizedMin
	levelOverrides = cleaned
	policyMu.Unlock()
}

// NotifyMinLevel returns the current notification minimum level.
func NotifyMinLevel() string {
	policyMu.RLock()
	defer policyMu.RUnlock()
	return notifyMinLevel
}

// Overrides returns a copy of the current per-event level overrides.
func Overrides() map[string]string {
	policyMu.RLock()
	defer policyMu.RUnlock()
	out := make(map[string]string, len(levelOverrides))
	maps.Copy(out, levelOverrides)
	return out
}

// ShouldNotify reports whether an event with the given level meets or exceeds
// the configured notification minimum level.
func ShouldNotify(level string) bool {
	return ShouldNotifyWithMin(level, NotifyMinLevel())
}

// ShouldNotifyWithMin evaluates level against an explicit minimum threshold.
func ShouldNotifyWithMin(level, minLevel string) bool {
	normalizedMin, ok := NormalizeNotifyMinLevel(minLevel)
	if !ok {
		normalizedMin = DefaultNotifyMinLevel
	}
	if normalizedMin == NotifyOff {
		return false
	}
	return LevelRank(level) >= LevelRank(normalizedMin)
}

// ResolveLevel computes the effective event level for eventKey.
//
//   - Unknown eventKey returns normalized fallbackLevel (or error/info when empty).
//   - Known eventKey uses the user override when configured, else DefaultLevel.
//   - When hadError is true on a normal multi-state lifecycle event, the result
//     is at least max(configured, fallbackLevel) (minimum warn) so failures are
//     not silently downgraded by a low normal level.
//   - Single-shot warning/alert events (RespectOverrideOnError=true) honor the
//     user's explicit override directly.
func ResolveLevel(eventKey, fallbackLevel string, hadError bool) string {
	fallback, ok := NormalizeLevel(fallbackLevel)
	if !ok {
		if hadError {
			fallback = LevelError
		} else {
			fallback = LevelInfo
		}
	}
	def, known := Lookup(eventKey)
	if !known {
		return fallback
	}

	policyMu.RLock()
	override, hasOverride := levelOverrides[def.Key]
	policyMu.RUnlock()

	configured := def.DefaultLevel
	if hasOverride {
		configured = override
	}

	if hadError {
		if def.RespectOverrideOnError {
			return configured
		}
		floor := maxLevel(fallback, LevelWarn)
		return maxLevel(configured, floor)
	}
	return configured
}

// ResetForTest restores default policy state. Tests only.
func ResetForTest() {
	policyMu.Lock()
	notifyMinLevel = DefaultNotifyMinLevel
	levelOverrides = map[string]string{}
	policyMu.Unlock()
}

func maxLevel(a, b string) string {
	if LevelRank(a) >= LevelRank(b) {
		return a
	}
	return b
}
