package applications

import (
	"strings"

	panelerr "panel/internal/platform/errors"
)

// gatewayAuthCallbackPath 是面板保留的网关认证回调路径；任何应用反代业务
// 路径都不得占用它，否则会与精确回调 location 冲突。
const gatewayAuthCallbackPath = "/_platform/auth/callback"

// NormalizedReverseProxyAuthVer 归一化认证凭证版本：新草稿 0/负值统一为 1。
func NormalizedReverseProxyAuthVer(value int) int {
	if value < 1 {
		return 1
	}
	return value
}

func validateReverseProxyPathReserved(path string) error {
	if strings.EqualFold(strings.TrimSpace(path), gatewayAuthCallbackPath) {
		return panelerr.Validation("application_reverse_proxy_path_reserved", "Reverse proxy path "+gatewayAuthCallbackPath+" is reserved for platform authentication")
	}
	return nil
}
