package applications

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
)

func reverseProxyAuthPanelErrorCode(t *testing.T, err error) string {
	t.Helper()
	var target *panelerr.Error
	if !errors.As(err, &target) {
		t.Fatalf("error = %v, want panelerr", err)
	}
	return target.Code
}

func TestReverseProxyRuleAuthFieldsNormalizeAndRoundTrip(t *testing.T) {
	rule := ReverseProxyRule{
		Domain:            "auth.example.test",
		TargetPort:        8080,
		AuthEnabled:       true,
		AuthVer:           0,
		AuthStrictOffline: true,
		Paths:             []ReverseProxyPath{{Path: "/"}},
	}
	resolved := resolveReverseProxyRule(rule)
	if !resolved.AuthEnabled || resolved.AuthVer != 1 || !resolved.AuthStrictOffline {
		t.Fatalf("resolved rule auth fields = enabled:%v ver:%d strict:%v, want true/1/true", resolved.AuthEnabled, resolved.AuthVer, resolved.AuthStrictOffline)
	}
	route := reverseProxyRouteFromRule(resolved, "panel-app-1")
	if !route.AuthEnabled || route.AuthVer != 1 || !route.AuthStrictOffline {
		t.Fatalf("exported route auth fields = %+v", route)
	}
	model := reverseProxyRuleToModel("app-1", resolved)
	if !model.AuthEnabled || model.AuthVer != 1 || !model.AuthStrictOffline {
		t.Fatalf("model auth fields = enabled:%v ver:%d strict:%v", model.AuthEnabled, model.AuthVer, model.AuthStrictOffline)
	}
	back := reverseProxyRouteFromModel(model)
	if !back.AuthEnabled || back.AuthVer != 1 || !back.AuthStrictOffline {
		t.Fatalf("model->rule auth fields = %+v", back)
	}
}

func TestReverseProxyRuleReservedCallbackPathRejected(t *testing.T) {
	rules := []ReverseProxyRule{{
		Domain:     "app.example.test",
		TargetPort: 8080,
		Paths:      []ReverseProxyPath{{Path: "/_platform/auth/callback"}},
	}}
	_, err := normalizeReverseProxyRules(rules)
	if got := reverseProxyAuthPanelErrorCode(t, err); got != "application_reverse_proxy_path_reserved" {
		t.Fatalf("reserved path error code = %q", got)
	}
}

func TestNormalizeReverseProxyRulesKeepsAuthFields(t *testing.T) {
	rules, err := normalizeReverseProxyRules([]ReverseProxyRule{{
		Domain:                 "auth.example.test",
		TargetPort:             8080,
		AuthEnabled:            true,
		AuthVer:                0,
		AuthStrictOffline:      true,
		CustomServerDirectives: []string{"error_page 401 = /x;"},
		Paths:                  []ReverseProxyPath{{Path: "/"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(rules) != 1 || !rules[0].AuthEnabled || rules[0].AuthVer != 1 || !rules[0].AuthStrictOffline {
		t.Fatalf("normalized rules auth fields = %+v", rules)
	}
	ctx := context.Background()
	svc, _, _, closeStore := newTestService(t)
	defer closeStore()
	rules[0].OriginServerIDs = []string{"srv-a"}
	rendered, err := svc.renderReverseProxyRules(ctx, rules, map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rendered) != 1 || !rendered[0].AuthEnabled || rendered[0].AuthVer != 1 || !rendered[0].AuthStrictOffline {
		t.Fatalf("rendered rules auth fields = %+v", rendered)
	}
	route := reverseProxyRouteFromRule(rendered[0], "panel-app-1")
	if !route.AuthEnabled || route.AuthVer != 1 || !route.AuthStrictOffline {
		t.Fatalf("rendered route auth fields = %+v", route)
	}
}

// TestReplaceApplicationReverseProxyRoutesPreservesAuthVer covers: 应用整应用
// delete+insert 必须保留旧域名的 auth_ver（普通保存不递增），并读取回填。
func TestReplaceApplicationReverseProxyRoutesPreservesAuthVer(t *testing.T) {
	svc, _, _, closeStore := newTestService(t)
	defer closeStore()
	ctx := context.Background()
	const appID = "app-auth-preserve"

	replace := func(rules []ReverseProxyRule) {
		t.Helper()
		if err := orm.WithTx(ctx, svc.db, func(tx *sql.Tx) error {
			return replaceApplicationReverseProxyRoutes(ctx, tx, appID, rules)
		}); err != nil {
			t.Fatalf("replace reverse proxy routes: %v", err)
		}
	}
	rule := func(port, authVer int) ReverseProxyRule {
		return ReverseProxyRule{
			Domain:            "auth.example.test",
			TargetPort:        port,
			AuthEnabled:       true,
			AuthVer:           authVer,
			AuthStrictOffline: true,
			Paths:             []ReverseProxyPath{{Path: "/"}},
		}
	}
	readAuthVer := func() int {
		t.Helper()
		var authVer int
		if err := svc.db.QueryRow(`SELECT auth_ver FROM reverse_proxy_routes WHERE app_id=? AND domain=?`, appID, "auth.example.test").Scan(&authVer); err != nil {
			t.Fatalf("read auth_ver: %v", err)
		}
		return authVer
	}

	replace([]ReverseProxyRule{rule(8080, 0)})
	if got := readAuthVer(); got != 1 {
		t.Fatalf("new route auth_ver = %d, want 1", got)
	}
	// 模拟显式失效端点递增后的 DB 值。
	if _, err := svc.db.Exec(`UPDATE reverse_proxy_routes SET auth_ver=5 WHERE app_id=? AND domain=?`, appID, "auth.example.test"); err != nil {
		t.Fatal(err)
	}
	// 整应用保存携带过期 authVer=1：必须保留旧值 5。
	replace([]ReverseProxyRule{rule(8081, 1)})
	if got := readAuthVer(); got != 5 {
		t.Fatalf("retained route auth_ver = %d, want preserved 5", got)
	}
	rules, err := svc.loadReverseProxyRoutes(ctx, appID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rules) != 1 || !rules[0].AuthEnabled || rules[0].AuthVer != 5 || !rules[0].AuthStrictOffline {
		t.Fatalf("loaded rules auth fields = %+v", rules)
	}
}
