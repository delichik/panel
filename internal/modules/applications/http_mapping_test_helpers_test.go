package applications

import (
	"net"
	"net/url"
	"strings"
)

// httpMappingLaunchProjection 是 HTTP 映射启动地址投影（测试辅助）。
type httpMappingLaunchProjection struct {
	URL       string `json:"url"`
	LaunchURL string `json:"launchUrl"`
}

// httpMappingLaunch 由外部访问地址、映射记录与一次性 ticket 构造启动投影。
func httpMappingLaunch(baseURL string, mapping HTTPMapping, ticket string) httpMappingLaunchProjection {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	mappingURL := strings.TrimSpace(mapping.URL)
	lower := strings.ToLower(mappingURL)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		mappingURL = base + "/" + strings.TrimLeft(mappingURL, "/")
	}
	if !strings.HasSuffix(mappingURL, "/") {
		mappingURL += "/"
	}
	launchURL := mappingURL + strings.TrimPrefix(httpMappingLaunchPath, "/") + "?t=" + url.QueryEscape(ticket)
	return httpMappingLaunchProjection{URL: mappingURL, LaunchURL: launchURL}
}

// httpMappingHostMatches 比较 Host 与期望主机（忽略端口与大小写，支持 IPv6）。
func httpMappingHostMatches(expected, actual string) bool {
	expectedHost := normalizeHTTPMappingHost(expected)
	actualHost := normalizeHTTPMappingHost(actual)
	return expectedHost != "" && expectedHost == actualHost
}

func normalizeHTTPMappingHost(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(value); err == nil {
		value = host
	} else if strings.HasPrefix(value, "[") && strings.HasSuffix(value, "]") {
		value = strings.TrimSuffix(strings.TrimPrefix(value, "["), "]")
	}
	return strings.ToLower(value)
}
