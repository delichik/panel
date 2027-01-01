package facilityapps

import (
	"strings"

	"panel/internal/modules/applications"
	appruntime "panel/internal/modules/applications/runtime"
)

// 入口代理平台访问认证（gateway-auth）的 Nginx 保留路径与内部 location。
// Agent 在宿主上通过 /run/panel-gateway-auth/auth.sock 暴露 /verify、
// /begin-login、/callback；Nginx 容器 bind mount 同路径目录访问该 socket。
const (
	gatewayAuthVerifyInternalPath = "/_internal_pgw_verify"
	gatewayAuthCallbackPath       = "/_platform/auth/callback"
	gatewayAuthLoginLocation      = "@pgw_login"
	gatewayAuthSocketPath         = "/run/panel-gateway-auth/auth.sock"
	gatewayAuthSocketBaseURL      = "http://unix:" + gatewayAuthSocketPath
	gatewayAuthCapability         = "gateway-auth"
)

// gatewayAuthProxyURL 返回访问 Agent Unix Socket 某个路径的 proxy_pass 地址。
func gatewayAuthProxyURL(path string) string {
	return gatewayAuthSocketBaseURL + ":" + path
}

// proxyHostGatewayAuthMount 把宿主 Agent 的 Unix Socket 目录按相同路径挂进
// 网关容器。目录由 Agent 创建/维护，容器以 rw 挂载目录本身。
func proxyHostGatewayAuthMount() appruntime.Mount {
	return appruntime.Mount{
		Type:   "host",
		Source: "/run/panel-gateway-auth",
		Target: "/run/panel-gateway-auth",
	}
}

// writeGatewayAuthLocationPreamble 在受保护业务 location 开头写入
// auth_request 与上游 Cookie 变量采集；statics/redirect 与 proxy location
// 都必须先经过 Agent 校验。
func writeGatewayAuthLocationPreamble(b *strings.Builder, indent string) {
	b.WriteString(indent + "auth_request " + gatewayAuthVerifyInternalPath + ";\n")
	b.WriteString(indent + "auth_request_set $pgw_upstream_cookie $upstream_http_x_pgw_upstream_cookie;\n")
}

// writeGatewayAuthVerifyOnly 用于 relay→origin 的网关内部转发：relay 仍需
// 校验访客凭证，但 origin 网关同样开启了认证，必须保留 __Host-PGW-* Cookie
// 让 origin 本地验签；否则 origin 会把内部转发当成未登录并返回 401 循环。
func writeGatewayAuthVerifyOnly(b *strings.Builder, indent string) {
	b.WriteString(indent + "auth_request " + gatewayAuthVerifyInternalPath + ";\n")
}

// writeGatewayAuthCookieIsolation 写入到代理业务 location 末尾：
// 用 Agent 过滤后的 Cookie 覆盖转发头，并剔除上游 Set-Cookie 中所有
// __Host-PGW-* 凭据，保留其余多条业务 Set-Cookie。
func writeGatewayAuthCookieIsolation(b *strings.Builder, indent string) {
	b.WriteString(indent + "proxy_set_header Cookie $pgw_upstream_cookie;\n")
	b.WriteString(indent + "proxy_set_header " + gatewayServiceTokenHeader + " \"\";\n")
	writeGatewayAuthCookieFilter(b, indent)
}

// writeGatewayAuthCookieFilter 只在代理业务 location 挂 Lua 响应过滤；
// 绝不挂到 Agent 认证内部 location，否则会误删 Agent 写出的 PGW Cookie。
func writeGatewayAuthCookieFilter(b *strings.Builder, indent string) {
	b.WriteString(indent + "header_filter_by_lua_block {\n")
	b.WriteString(indent + "    local set_cookie = ngx.resp.get_headers()[\"set-cookie\"]\n")
	b.WriteString(indent + "    if set_cookie then\n")
	b.WriteString(indent + "        if type(set_cookie) == \"string\" then\n")
	b.WriteString(indent + "            set_cookie = { set_cookie }\n")
	b.WriteString(indent + "        end\n")
	b.WriteString(indent + "        local kept = {}\n")
	b.WriteString(indent + "        for _, value in ipairs(set_cookie) do\n")
	b.WriteString(indent + "            if not string.find(value, \"^%s*__Host%-PGW%-\") then\n")
	b.WriteString(indent + "                table.insert(kept, value)\n")
	b.WriteString(indent + "            end\n")
	b.WriteString(indent + "        end\n")
	b.WriteString(indent + "        if #kept == 0 then\n")
	b.WriteString(indent + "            ngx.header[\"Set-Cookie\"] = nil\n")
	b.WriteString(indent + "        else\n")
	b.WriteString(indent + "            ngx.header[\"Set-Cookie\"] = kept\n")
	b.WriteString(indent + "        end\n")
	b.WriteString(indent + "    end\n")
	writeNotFoundHeaderLua(b, indent+"    ")
	b.WriteString(indent + "}\n")
}

// writeGatewayAuthProxyLocation 写入一个受保护 server 的认证内部/保留 location：
// 精确回调路径、auth_request 校验端点、登录发起命名 location。
// 这些 location 的响应头与 Set-Cookie 必须原样透传，不做任何 Lua 过滤。
func writeGatewayAuthProxyLocation(b *strings.Builder, inheritedAddHeaders []applications.HTTPHeader) {
	// 回调保留原始 query string（code/state），由 Agent /callback 解析。
	writeGatewayAuthUnixLocation(b, "location = "+gatewayAuthCallbackPath+" {", "/callback$is_args$args", true, false, inheritedAddHeaders)
	writeGatewayAuthUnixLocation(b, "location = "+gatewayAuthVerifyInternalPath+" {", "/verify", false, true, nil)
	writeGatewayAuthUnixLocation(b, "location "+gatewayAuthLoginLocation+" {", "/begin-login", false, false, inheritedAddHeaders)
}

func writeGatewayAuthUnixLocation(b *strings.Builder, header, agentPath string, accessLogOff, internal bool, inheritedAddHeaders []applications.HTTPHeader) {
	b.WriteString("        " + header + "\n")
	if internal {
		b.WriteString("            internal;\n")
	}
	if accessLogOff {
		b.WriteString("            access_log off;\n")
	}
	if strings.HasPrefix(header, "location @") {
		// Nginx rejects a proxy_pass with a URI part inside a named location.
		// Rewrite to the Agent path first, then pass the rewritten URI to the
		// bare Unix-socket upstream. $request_uri still holds the original
		// client request for X-Original-URI below.
		b.WriteString("            rewrite ^ " + agentPath + "? break;\n")
		b.WriteString("            proxy_pass " + gatewayAuthSocketBaseURL + ";\n")
	} else {
		b.WriteString("            proxy_pass " + gatewayAuthProxyURL(agentPath) + ";\n")
	}
	b.WriteString("            proxy_http_version 1.1;\n")
	b.WriteString("            proxy_set_header Connection \"\";\n")
	b.WriteString("            proxy_pass_request_body off;\n")
	b.WriteString("            proxy_set_header Content-Length \"\";\n")
	// /begin-login 从 X-Original-URI 读取完整站内路径+查询串；Host/Cookie/
	// Accept/Sec-Fetch-* 必须透传原始值，客户端伪造的 X-Original-URI 被覆盖。
	b.WriteString("            proxy_set_header Host $host;\n")
	b.WriteString("            proxy_set_header Cookie $http_cookie;\n")
	b.WriteString("            proxy_set_header Accept $http_accept;\n")
	b.WriteString("            proxy_set_header Sec-Fetch-Mode $http_sec_fetch_mode;\n")
	b.WriteString("            proxy_set_header Sec-Fetch-Dest $http_sec_fetch_dest;\n")
	b.WriteString("            proxy_set_header X-Original-URI $request_uri;\n")
	b.WriteString("            proxy_set_header X-Original-Method $request_method;\n")
	b.WriteString("            proxy_set_header X-Forwarded-Proto $scheme;\n")
	b.WriteString("            proxy_cache off;\n")
	if accessLogOff || len(inheritedAddHeaders) > 0 {
		// 回调/登录 location 复用安全响应头继承逻辑；回调同时关闭访问日志，
		// 避免 code/state 查询串进入 stdout。
		writeGatewayAuthInheritedHeaders(b, "            ", inheritedAddHeaders)
	}
	b.WriteString("        }\n")
}

func writeGatewayAuthInheritedHeaders(b *strings.Builder, indent string, inheritedAddHeaders []applications.HTTPHeader) {
	for _, header := range inheritedAddHeaders {
		b.WriteString(indent + "add_header " + header.Name + " " + header.Value + " always;\n")
	}
}

// forceGatewayAuthServerDirectives 在合并自定义 server directives 之后强制保留
// 认证所需的面板生成项：error_page 401 必须指向 @pgw_login，且必须关闭
// proxy_intercept_errors，避免吞掉上游业务容器自身的 401/403 响应。
func forceGatewayAuthServerDirectives(directives []nginxDirective) []nginxDirective {
	out := make([]nginxDirective, 0, len(directives)+2)
	for _, directive := range directives {
		switch directive.Name {
		case "error_page":
			reserved := false
			for _, token := range []string{"401", "404", "500", "502", "503", "504"} {
				if containsDirectiveToken(directive.Args, token) {
					reserved = true
					break
				}
			}
			if reserved {
				continue
			}
		case "proxy_intercept_errors":
			continue
		}
		out = append(out, directive)
	}
	out = append(out,
		nginxDirective{Name: "error_page", Args: "502 503 504 @panel_upstream_unavailable"},
		nginxDirective{Name: "error_page", Args: "404 @panel_upstream_unavailable"},
		// auth_request 把 Agent 的 503/超时等非 2xx/401/403 子请求结果折叠为
		// 500；受保护入口把它映射回 503 fail-closed 页面，不改变业务源站自身的
		// 500（proxy_intercept_errors off）。
		nginxDirective{Name: "error_page", Args: "500 =503 @panel_upstream_unavailable"},
		nginxDirective{Name: "error_page", Args: "401 = " + gatewayAuthLoginLocation},
		nginxDirective{Name: "proxy_intercept_errors", Args: "off"},
	)
	return out
}

func containsDirectiveToken(args, token string) bool {
	for _, field := range strings.Fields(args) {
		if field == token {
			return true
		}
	}
	return false
}

// isReservedGatewayAuthPath 判断业务路由路径是否与保留回调路径冲突。
// 固定保留 _platform/auth/callback，禁止业务 location 使用同一路径。
func isReservedGatewayAuthPath(path string) bool {
	path = strings.TrimSpace(path)
	if path == "" {
		return false
	}
	return strings.EqualFold(path, gatewayAuthCallbackPath)
}
