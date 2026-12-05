package eventpolicy

import "testing"

func TestCatalogUniqueAndValid(t *testing.T) {
	items := Catalog()
	if len(items) == 0 {
		t.Fatal("catalog must not be empty")
	}
	seen := make(map[string]struct{}, len(items))
	for _, item := range items {
		if item.Key == "" {
			t.Fatal("catalog entry has empty key")
		}
		if item.Group == "" {
			t.Fatalf("catalog entry %q has empty group", item.Key)
		}
		if _, ok := NormalizeLevel(item.DefaultLevel); !ok {
			t.Fatalf("catalog entry %q has invalid default level %q", item.Key, item.DefaultLevel)
		}
		if _, dup := seen[item.Key]; dup {
			t.Fatalf("duplicate catalog key %q", item.Key)
		}
		seen[item.Key] = struct{}{}
	}
}

func TestNormalizeAndCompareLevels(t *testing.T) {
	if got, ok := NormalizeLevel("WARNING"); !ok || got != LevelWarn {
		t.Fatalf("NormalizeLevel(WARNING) = (%q, %v), want (warn, true)", got, ok)
	}
	if _, ok := NormalizeLevel("off"); ok {
		t.Fatal("NormalizeLevel(off) should fail")
	}
	if got, ok := NormalizeNotifyMinLevel("OFF"); !ok || got != NotifyOff {
		t.Fatalf("NormalizeNotifyMinLevel(OFF) = (%q, %v), want (off, true)", got, ok)
	}
	if !(LevelRank(LevelDebug) < LevelRank(LevelInfo) &&
		LevelRank(LevelInfo) < LevelRank(LevelWarn) &&
		LevelRank(LevelWarn) < LevelRank(LevelError)) {
		t.Fatal("level rank ordering must be debug < info < warn < error")
	}
}

func TestShouldNotifyThreshold(t *testing.T) {
	defer ResetForTest()

	// Default threshold is info: debug suppressed, info+ allowed.
	if ShouldNotify(LevelDebug) {
		t.Fatal("default threshold should suppress debug")
	}
	for _, lvl := range []string{LevelInfo, LevelWarn, "warning", LevelError} {
		if !ShouldNotify(lvl) {
			t.Fatalf("default threshold should allow %q", lvl)
		}
	}

	Configure(LevelWarn, nil)
	if ShouldNotify(LevelDebug) || ShouldNotify(LevelInfo) {
		t.Fatal("warn threshold should suppress debug and info")
	}
	if !ShouldNotify(LevelWarn) || !ShouldNotify(LevelError) {
		t.Fatal("warn threshold should allow warn and error")
	}

	Configure(LevelDebug, nil)
	if !ShouldNotify(LevelDebug) {
		t.Fatal("debug threshold should allow debug")
	}

	Configure(NotifyOff, nil)
	for _, lvl := range []string{LevelDebug, LevelInfo, LevelWarn, LevelError} {
		if ShouldNotify(lvl) {
			t.Fatalf("off threshold should suppress %q", lvl)
		}
	}
}

func TestResolveLevelOverrides(t *testing.T) {
	defer ResetForTest()

	// Quiet routine task defaults to debug when healthy, error when failed.
	if got := ResolveLevel("server_agent_check", LevelInfo, false); got != LevelDebug {
		t.Fatalf("default server_agent_check healthy = %q, want debug", got)
	}
	if got := ResolveLevel("server_agent_check", LevelError, true); got != LevelError {
		t.Fatalf("default server_agent_check failed = %q, want error", got)
	}
	// Variant task types resolve through their canonical catalog entry.
	if got := ResolveLevel("package_upgrade_security", LevelInfo, false); got != LevelWarn {
		t.Fatalf("default package_upgrade_security healthy = %q, want warn", got)
	}
	if got := ResolveLevel("application_image_upgrade_all", LevelInfo, false); got != LevelWarn {
		t.Fatalf("default application_image_upgrade_all healthy = %q, want warn", got)
	}
	if got := ResolveLevel("certificate_renew", LevelInfo, false); got != LevelInfo {
		t.Fatalf("default certificate_renew healthy = %q, want info", got)
	}
	// Default error for critical alerts.
	if got := ResolveLevel("application_disabled", LevelWarn, false); got != LevelError {
		t.Fatalf("default application_disabled = %q, want error", got)
	}
	if got := ResolveLevel("orchestrator_observation_rejected", LevelWarn, true); got != LevelError {
		t.Fatalf("default orchestrator_observation_rejected = %q, want error", got)
	}

	// Customizing canonical keys and migrating legacy alias overrides.
	Configure(LevelInfo, map[string]string{
		"server_agent_check":                "warn",
		"server_restart":                    "debug",
		"package_upgrade_all":               "info", // alias -> package_upgrade
		"orchestrator_observation_rejected": "info",
		"unknown_event_key":                 "error", // ignored by sanitize
	})

	if got := ResolveLevel("server_agent_check", LevelDebug, false); got != LevelWarn {
		t.Fatalf("overridden server_agent_check healthy = %q, want warn", got)
	}
	if got := ResolveLevel("server_restart", LevelInfo, false); got != LevelDebug {
		t.Fatalf("overridden server_restart healthy = %q, want debug", got)
	}
	// Alias override applies to all variants of package_upgrade.
	if got := ResolveLevel("package_upgrade_selected", LevelInfo, false); got != LevelInfo {
		t.Fatalf("overridden package_upgrade_selected = %q, want info", got)
	}
	// Failures on normal lifecycle tasks stay at error even when base level is debug.
	if got := ResolveLevel("server_restart", LevelError, true); got != LevelError {
		t.Fatalf("overridden server_restart failed = %q, want error", got)
	}
	// Single-shot alert event honors user override directly.
	if got := ResolveLevel("orchestrator_observation_rejected", LevelWarn, true); got != LevelInfo {
		t.Fatalf("overridden orchestrator_observation_rejected = %q, want info", got)
	}
	// Unknown key falls back to caller level.
	if got := ResolveLevel("unregistered_custom_event", LevelWarn, false); got != LevelWarn {
		t.Fatalf("unknown event key = %q, want warn", got)
	}
}
