package facilityapps

import "strings"

const (
	proxyNotFoundBodyFilterPath          = proxyConfigRoot + "/errors/not-found-body.lua"
	proxyNotFoundBodyFilterContainerPath = proxyErrorPageContainerRoot + "/not-found-body.lua"
)

// proxyNotFoundHeaderLua rewrites browser-facing upstream 404 responses with the
// same Seamark error page used for upstream connection failures. API requests
// (Accept without text/html) keep the origin response untouched.
const proxyNotFoundHeaderLua = `local function panel_replace_plain(text, from, to)
    local start = string.find(text, from, 1, true)
    if not start then
        return text
    end
    return string.sub(text, 1, start - 1) .. to .. string.sub(text, start + #from)
end
if ngx.status == 404 and ngx.var.http_accept and string.find(string.lower(ngx.var.http_accept), "text/html", 1, true) then
    local file = io.open("/etc/panel-nginx/errors/upstream-unavailable.html", "rb")
    if file then
        local html = file:read("*a")
        file:close()
        if html and html ~= "" then
            html = panel_replace_plain(html, '<!--# echo var="status" default="502" -->', "404")
            html = panel_replace_plain(html, '<!--# echo var="request_id" default="" -->', ngx.var.request_id or "")
            html = panel_replace_plain(html, '<!--# echo var="time_iso8601" default="" -->', ngx.var.time_iso8601 or "")
            ngx.ctx.panel_not_found_body = html
            ngx.header["Content-Type"] = "text/html; charset=utf-8"
            ngx.header["Content-Length"] = tostring(#html)
            ngx.header["Content-Encoding"] = nil
            ngx.header["ETag"] = nil
            ngx.header["Cache-Control"] = "no-store"
            ngx.header["X-Request-Id"] = ngx.var.request_id or ""
        end
    end
end`

const proxyNotFoundBodyFilterLua = `if not ngx.ctx.panel_not_found_body then
    return
end
if ngx.ctx.panel_not_found_sent then
    ngx.arg[1] = nil
    ngx.arg[2] = true
    return
end
ngx.ctx.panel_not_found_sent = true
ngx.arg[1] = ngx.ctx.panel_not_found_body
ngx.arg[2] = true
`

func writeIndentedLua(b *strings.Builder, indent, script string) {
	for _, line := range strings.Split(script, "\n") {
		b.WriteString(indent + line + "\n")
	}
}

// writeNotFoundHeaderLua must be called from inside a
// header_filter_by_lua_block, optionally after the gateway cookie filter.
func writeNotFoundHeaderLua(b *strings.Builder, indent string) {
	writeIndentedLua(b, indent, proxyNotFoundHeaderLua)
}

// writeNotFoundHeaderFilter installs the 404 rewrite for proxy locations that
// do not already have a gateway-auth header filter block.
func writeNotFoundHeaderFilter(b *strings.Builder, indent string) {
	b.WriteString(indent + "header_filter_by_lua_block {\n")
	writeNotFoundHeaderLua(b, indent+"    ")
	b.WriteString(indent + "}\n")
}

func writeNotFoundBodyFilter(b *strings.Builder, indent string) {
	b.WriteString(indent + "body_filter_by_lua_file " + proxyNotFoundBodyFilterContainerPath + ";\n")
}
