package i18n

import (
	"strings"
	"testing"
)

func TestTranslateLocalePreservesRuntimeErrorDetails(t *testing.T) {
	got := TranslateLocale(LocaleSimplifiedChinese, "application_runtime_operation_failed", "Application runtime operation failed: create container failed")
	if !strings.HasPrefix(got, "应用运行时操作失败：") || !strings.Contains(got, "create container failed") {
		t.Fatalf("translation = %q", got)
	}
}

func TestTranslateLocaleUsesSpecificRuntimeDeploymentPrefix(t *testing.T) {
	got := TranslateLocale(LocaleSimplifiedChinese, "application_runtime_operation_failed", "Application runtime operation failed: deployment failed on 1 of 2 targets: srv-a: agent down")
	if !strings.HasPrefix(got, "应用运行时操作失败：部署失败目标 1 of 2 targets") || !strings.Contains(got, "srv-a: agent down") {
		t.Fatalf("translation = %q", got)
	}
}

func TestTranslateLocaleUsesCodeSpecificPrefix(t *testing.T) {
	got := TranslateLocale(LocaleSimplifiedChinese, "cloudflare_unreachable", "Cloudflare API unreachable: dial tcp timeout")
	if !strings.HasPrefix(got, "无法访问 Cloudflare API：") || !strings.Contains(got, "dial tcp timeout") {
		t.Fatalf("translation = %q", got)
	}
}

func TestTranslateLocalePreservesCloudflareAPIErrorDetails(t *testing.T) {
	got := TranslateLocale(LocaleSimplifiedChinese, "cloudflare_api_error", "Cloudflare API error: 1004: DNS Validation Error")
	if !strings.HasPrefix(got, "Cloudflare API 错误 ") || !strings.Contains(got, "1004: DNS Validation Error") {
		t.Fatalf("translation = %q", got)
	}
}

func TestTranslateLocaleCoversReverseProxyFacilityValidation(t *testing.T) {
	tests := map[string]string{
		"facility_domain_servers_required":                       "每个域名必须至少选择一个入口节点",
		"facility_upstream_domain_application_conflict":          "上游模式域名由反向代理设施独占，不能与普通应用共用",
		"facility_reverse_proxy_config_changed":                  "反向代理设施配置已被其他操作修改，请重新加载后再保存",
		"reverse_proxy_header_name_invalid":                      "自定义 Header 名称无效",
		"facility_custom_directives_invalid":                     "自定义 Nginx 指令无效",
		"facility_http_port_mode_invalid":                        "80 端口策略必须为保留服务或跳转到 HTTPS",
		"facility_proxy_image_unavailable":                       "入口代理镜像状态不可用",
		"facility_proxy_image_update_in_progress":                "入口代理镜像更新正在进行",
		"facility_proxy_image_rollback_failed":                   "入口代理镜像回滚失败",
		"facility_server_tokens_invalid":                         "server_tokens 必须为 on 或 off",
		"facility_client_max_body_size_invalid":                  "client_max_body_size 格式或范围无效",
		"facility_tls_min_version_invalid":                       "TLS 最低版本必须为 1.2 或 1.3",
		"facility_image_update_interval_invalid":                 "镜像更新节点间隔必须在 0 到 600 秒之间",
		"application_reverse_proxy_http_port_mode_invalid":       "反向代理 80 端口策略必须为 serve 或 redirect",
		"application_reverse_proxy_client_max_body_size_invalid": "反向代理请求体上限格式或范围无效",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversAutoUpdateValidation(t *testing.T) {
	tests := map[string]string{
		"invalid_auto_update_schedule_time": "自动更新执行时间必须为 HH:MM 格式",
		"invalid_auto_update_packages_mode": "软件包更新范围必须为仅安全或全部",
		"auto_update_disabled":              "自动更新已关闭",
		"auto_update_unavailable":           "自动更新服务不可用",
		"invalid_image_registry_endpoint":   "镜像仓库地址必须为不带协议/路径/凭据的 host 或 host:port",
		"invalid_ssh_access_retention":      "SSH 访问保留天数必须在 1 到 3650 之间",
		"ssh_access_state_invalid":          "SSH 访问状态必须为 open、closed 或 all",
		"ssh_access_page_invalid":           "SSH 访问分页参数无效",
		"ssh_access_time_invalid":           "SSH 访问时间参数无效",
		"invalid_image_registry_scheme":     "镜像仓库协议必须为 http 或 https",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversImagePreflight(t *testing.T) {
	tests := map[string]string{
		"image_preflight_failed":     "镜像预检失败",
		"image_version_line_invalid": "镜像版本线不匹配，已拒绝升级",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversNetworkProbeValidation(t *testing.T) {
	tests := map[string]string{
		"network_probe_mode_invalid":         "网络探测模式必须为 all 或 selected",
		"network_probe_servers_required":     "选择指定节点模式时必须至少选择一个探测节点",
		"network_probe_server_not_found":     "所选探测节点不存在",
		"network_probe_interval_invalid":     "探测间隔必须在 1 到 60 分钟之间",
		"network_probe_ping_count_invalid":   "每次探测的 ping 包数必须在 1 到 10 之间",
		"network_probe_ping_timeout_invalid": "单包超时必须在 1 到 10 秒之间",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

// TestTranslateLocaleCoversAgentTimeSyncFailure pins the zh-CN message of the
// agent deployment clock-synchronization prerequisite error (AGT-DEP-009).
func TestTranslateLocaleCoversAgentTimeSyncFailure(t *testing.T) {
	if got := TranslateLocale(LocaleSimplifiedChinese, "agent_time_sync_failed", "fallback"); got != "目标服务器时钟同步失败，详情见任务日志" {
		t.Fatalf("translation for agent_time_sync_failed = %q", got)
	}
}

func TestTranslateLocaleCoversNewErrorCodes(t *testing.T) {
	tests := map[string]string{
		"application_deletion_requested": "已请求删除该应用",
		"task_cancel_unsupported":        "该任务类型不能取消",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversGatewayAuthErrors(t *testing.T) {
	tests := map[string]string{
		"gateway_auth_https_required":             "开启平台访问认证前必须先启用 HTTPS 并为该域名配置有效证书",
		"gateway_auth_agent_capability_missing":   "服务该域名的部分网关节点不支持平台访问认证，请先升级这些节点的 Agent",
		"facility_route_path_reserved":            "该路径为平台访问认证回调保留路径，不能作为业务路由",
		"application_reverse_proxy_path_reserved": "该路径为平台访问认证回调保留路径，不能作为业务路由",
		"gateway_auth_transaction_required":       "缺少平台授权事务",
		"gateway_auth_session_invalid":            "平台会话已失效，请重新登录",
		"gateway_auth_clock_skew_exceeded":        "网关节点与 Panel 的时间偏差超过允许范围",
		"gateway_auth_stale_version":              "网关收到旧的认证策略版本，已保留当前策略",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversNewExactMessages(t *testing.T) {
	tests := []struct{ code, message, want string }{
		{"not_found", "certificate not found", "证书不存在"},
		{"not_found", "agent resource not found", "Agent 资源不存在"},
		{"remote_timeout", "Remote command timed out", "远程命令超时"},
	}
	for _, tt := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, tt.code, tt.message); got != tt.want {
			t.Fatalf("translation for %q = %q, want %q", tt.message, got, tt.want)
		}
	}
}

func TestTranslateLocaleUsesAgentRequestInvalidPrefix(t *testing.T) {
	got := TranslateLocale(LocaleSimplifiedChinese, "agent_request_invalid", "Agent request invalid: bad input")
	if got != "Agent 请求无效：bad input" {
		t.Fatalf("translation = %q", got)
	}
}

// TestTranslateLocaleCoversAppearanceErrors pins the nine zh-CN messages of the
// appearance settings/background upload error codes.
func TestTranslateLocaleCoversAppearanceErrors(t *testing.T) {
	tests := map[string]string{
		"invalid_theme_mode":             "主题模式必须为 system、light 或 dark",
		"invalid_appearance_accent":      "强调色必须是受支持的预设之一",
		"invalid_background_kind":        "背景类型必须为 none、preset 或 image，且预设 id 必须有效",
		"background_required":            "缺少背景图片",
		"background_too_large":           "背景图片不能超过 8 MiB",
		"background_unsupported_type":    "背景图片只支持 JPEG 或 PNG 格式",
		"background_invalid_image":       "背景图片无效或已损坏",
		"background_dimensions_exceeded": "背景图片不能超过 4096×4096 或 1200 万像素",
		"background_store_failed":        "保存背景图片失败",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}


func TestTranslateLocaleCoversServerCleanupDelete(t *testing.T) {
	tests := map[string]string{
		"server_delete_invalid":             "删除服务器参数无效",
		"server_cleanup_delete_in_progress": "该服务器的数据清理与移除任务正在执行中",
		"server_cleanup_failed":             "清理服务器数据失败，服务器尚未从系统移除",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversWebDAVValidation(t *testing.T) {
	tests := map[string]string{
		"invalid_webdav_username":  "启用 WebDAV 时必须填写用户名",
		"webdav_password_required": "启用 WebDAV 前必须先设置密码",
		"invalid_webdav_password":  "WebDAV 密码至少需要 8 个字符",
		"invalid_webdav_mount":     "未知的 WebDAV 挂载目录",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}
}

func TestTranslateLocaleCoversIdentityAndRBACErrors(t *testing.T) {
	tests := map[string]string{
		"setup_completed":                            "Panel 已完成初始化",
		"builtin_username_locked":                    "内置管理员用户名在首次登录后不可修改",
		"username_taken":                             "用户名已被占用",
		"admin_password_required":                    "密码不能为空",
		"admin_password_too_long":                    "密码不能超过 72 字节",
		"permission_denied":                          "权限不足",
		"credential_scope_restricted":                "临时访问凭据无权执行此操作",
		"credential_read_only":                       "临时访问凭据仅支持只读操作",
		"invalid_credential_name":                    "临时访问凭据名称长度必须在 1 到 64 个字符之间",
		"invalid_credential_note":                    "临时访问凭据备注不能超过 200 个字符",
		"invalid_credential_expiry":                  "临时访问凭据有效期必须在 60 到 7200 秒之间",
		"invalid_credential_scope":                   "临时访问凭据权限范围必须为 readonly 或 readwrite",
		"credential_management_requires_write_scope": "管理类访问需要 readwrite 权限范围",
		"credential_limit_reached":                   "当前活跃的临时访问凭据数量已达上限",
		"credential_token_unavailable":               "该临时访问凭据的密钥当前不可查看",
		"credential_usage_invalid":                   "凭据适用场景无效，至少需要选择一个合法场景",
		"credential_usage_incompatible":              "该凭据类型与所选适用场景不兼容",
		"credential_usage_in_use":                    "该凭据正在被对应资源引用，无法移除该适用场景",
		"image_registry_prefix_required":             "镜像仓库前缀不能为空",
		"image_registry_prefix_invalid":              "镜像仓库前缀格式无效，应为不含协议的 host[:port][/path]",
		"image_registry_prefix_conflict":             "该镜像仓库前缀已存在",
		"image_registry_name_required":               "镜像仓库名称不能为空",
		"image_registry_scheme_invalid":              "镜像仓库协议必须为 http 或 https",
		"image_registry_ca_invalid":                  "CA 证书必须为合法的 PEM 格式 X.509 证书",
		"image_registry_mirror_invalid":              "加速镜像地址格式无效，应为不含协议与路径的 host[:port]",
		"image_registry_default_immutable":           "默认 Docker Hub 仓库不可删除",
		"image_registry_default_prefix_immutable":    "默认 Docker Hub 仓库的前缀不可修改",
		"image_registry_not_found":                   "镜像仓库不存在",
		"invalid_user_status":                        "用户状态必须为 active 或 disabled",
		"cannot_disable_self":                        "不能禁用当前登录账号",
		"display_name_required":                      "显示名称不能为空",
		"cannot_delete_self":                         "不能删除当前登录账号",
		"role_in_use":                                "该角色仍被用户使用，无法删除",
		"builtin_role_not_assignable":                "管理员角色保留给内置管理员，无法分配给其他用户",
		"invalid_role_name":                          "角色名称长度必须在 1 到 80 个字符之间",
		"unknown_permission":                         "角色包含未知权限",
		"role_permissions_required":                  "请至少选择一项权限",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}

	prefixTests := []struct {
		code    string
		message string
		want    string
	}{
		{"invalid_username", "Username must be 3..64 characters", "用户名长度必须在 3 到 64 个字符之间"},
		{"invalid_username", "Username may only contain letters, digits, dot, underscore and hyphen", "用户名只能包含字母、数字、点、下划线和连字符"},
		{"builtin_admin_immutable", "Built-in administrator cannot be deleted", "内置管理员不可删除"},
		{"builtin_admin_immutable", "Built-in administrator password can only be changed by itself", "内置管理员密码只能由本人修改"},
		{"builtin_role_immutable", "Built-in role cannot be modified", "内置角色不可修改"},
		{"role_not_found", "Role not found: role-1", "角色不存在：role-1"},
		{"permission_not_grantable", "Permission is reserved for the built-in administrator: access.users", "该权限保留给内置管理员，不能授予自定义角色：access.users"},
		{"not_found", "user not found", "用户不存在"},
		{"not_found", "role not found", "角色不存在"},
		{"not_found", "access credential not found", "临时访问凭据不存在"},
		{"not_found", "event not found", "事件不存在"},
	}
	for _, tt := range prefixTests {
		if got := TranslateLocale(LocaleSimplifiedChinese, tt.code, tt.message); got != tt.want {
			t.Fatalf("translation for (%s, %q) = %q, want %q", tt.code, tt.message, got, tt.want)
		}
	}
}

func TestTranslateLocaleCoversEventsLogsAndNotificationsErrors(t *testing.T) {
	tests := map[string]string{
		"events_cursor_invalid":             "事件游标必须为非负整数",
		"events_id_invalid":                 "事件 ID 不能为空",
		"events_after_invalid":              "after 参数必须为非负整数",
		"events_clear_confirmation_invalid": "确认文本必须完全匹配 CLEAR EVENTS AND LOGS",
		"events_origin_invalid":             "事件来源必须为 user、system 或 process",
		"events_time_invalid":               "时间参数必须使用 RFC3339 格式",
		"events_time_range_invalid":         "开始时间不能晚于结束时间",
		"events_boolean_invalid":            "hadError 必须为 true 或 false",
		"logs_limit_invalid":                "日志条数上限必须在 1 到 2000 之间",
		"notifications_after_invalid":       "after 参数必须为非负整数",
		"notifications_wait_invalid":        "等待时间必须在 0 到 30 秒之间",
	}
	for code, want := range tests {
		if got := TranslateLocale(LocaleSimplifiedChinese, code, "fallback"); got != want {
			t.Fatalf("translation for %s = %q, want %q", code, got, want)
		}
	}

	prefixTests := []struct {
		code    string
		message string
		want    string
	}{
		{"events_query_invalid", "Unknown or repeated events query parameter: foo", "未知或重复的事件查询参数：foo"},
		{"events_limit_invalid", "limit must be between 1 and 500", "事件条数上限必须在 1 到 500 之间"},
		{"events_limit_invalid", "limit must be between 1 and 2000", "事件条数上限必须在 1 到 2000 之间"},
		{"logs_query_invalid", "Unknown or repeated logs query parameter: bar", "未知或重复的日志查询参数：bar"},
		{"notifications_query_invalid", "Unknown or repeated notifications query parameter: baz", "未知或重复的通知查询参数：baz"},
	}
	for _, tt := range prefixTests {
		if got := TranslateLocale(LocaleSimplifiedChinese, tt.code, tt.message); got != tt.want {
			t.Fatalf("translation for (%s, %q) = %q, want %q", tt.code, tt.message, got, tt.want)
		}
	}
}
