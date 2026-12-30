package gatewayauth

import (
	"net/url"
	"strings"
)

// normalizeDomain lowercases a Host/domain value and removes surrounding
// whitespace and trailing dots. Ports are not accepted.
func normalizeDomain(raw string) string {
	domain := strings.ToLower(strings.TrimSpace(raw))
	for strings.HasSuffix(domain, ".") {
		domain = strings.TrimSuffix(domain, ".")
	}
	return domain
}

// validDomain accepts ASCII DNS hostnames (including label underscores used
// by some internal hosts) and rejects ports, paths, whitespace and control
// characters.
func validDomain(domain string) bool {
	if domain == "" || len(domain) > 253 {
		return false
	}
	labels := strings.Split(domain, ".")
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
				continue
			}
			return false
		}
	}
	return true
}

func hasControl(value string) bool {
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

func validState(state string) bool {
	return state != "" && len(state) <= 1024 && !hasControl(state)
}

func validCodeChallenge(challenge string) bool {
	if challenge == "" || len(challenge) > 256 || hasControl(challenge) {
		return false
	}
	return !strings.ContainsAny(challenge, " \t")
}

func validCodeVerifier(verifier string) bool {
	if verifier == "" || len(verifier) > 1024 || hasControl(verifier) {
		return false
	}
	return !strings.ContainsAny(verifier, " \t")
}

func safeRelativeForm(value string) bool {
	if !strings.HasPrefix(value, "/") || strings.HasPrefix(value, "//") {
		return false
	}
	if strings.ContainsRune(value, '\\') || hasControl(value) {
		return false
	}
	return true
}

// safeLocalPath validates an original_uri that will be sent back to the
// gateway as redirect_uri. It must stay a single-site relative path even after
// repeated percent-decoding; encoded "//" or backslashes (and their double
// encoded forms) are rejected to prevent external redirect ambiguity.
func safeLocalPath(raw string) bool {
	if raw == "" || !strings.HasPrefix(raw, "/") {
		return false
	}
	current := raw
	for i := 0; i < 5; i++ {
		if !safeRelativeForm(current) {
			return false
		}
		decoded, err := url.PathUnescape(current)
		if err != nil {
			return false
		}
		if decoded == current {
			return true
		}
		current = decoded
	}
	return false
}
