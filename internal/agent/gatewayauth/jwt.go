package gatewayauth

import (
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"
)

const (
	gatewayJWTHelperType = "JWT"
	gatewayJWTAlgorithm  = "RS256"
	gatewayJWTClaimType  = "pgw+jwt"
	gatewayJWTIssuer     = "seamark"
)

type gatewayJWTHeader struct {
	Alg string `json:"alg"`
	Typ string `json:"typ"`
	Kid string `json:"kid"`
}

type gatewayJWTClaims struct {
	Typ    string          `json:"typ"`
	Iss    string          `json:"iss"`
	Aud    json.RawMessage `json:"aud"`
	Origin string          `json:"origin"`
	Ver    int64           `json:"ver"`
	Iat    int64           `json:"iat"`
	Exp    int64           `json:"exp"`
	Jti    string          `json:"jti"`
	Sub    string          `json:"sub"`
	Ug     int64           `json:"ug"`
}

type verifiedClaims struct {
	Exp        int64
	Iat        int64
	Jti        string
	Subject    string
	Generation int64
}

func parseRSAPublicKeyPEM(value string) (*rsa.PublicKey, error) {
	block, _ := pem.Decode([]byte(strings.TrimSpace(value)))
	if block == nil {
		return nil, errors.New("invalid public key pem")
	}
	if parsed, err := x509.ParsePKIXPublicKey(block.Bytes); err == nil {
		key, ok := parsed.(*rsa.PublicKey)
		if !ok {
			return nil, errors.New("public key is not RSA")
		}
		return key, nil
	}
	if key, err := x509.ParsePKCS1PublicKey(block.Bytes); err == nil {
		return key, nil
	}
	return nil, fmt.Errorf("unsupported public key pem type %q", block.Type)
}

func decodeJWTBase64(value string) ([]byte, error) {
	if value == "" {
		return nil, errors.New("empty jwt part")
	}
	if out, err := base64.RawURLEncoding.DecodeString(value); err == nil {
		return out, nil
	}
	return base64.URLEncoding.DecodeString(value)
}

func parseAudienceValues(raw json.RawMessage, origin string) ([]string, error) {
	var values []string
	if len(raw) > 0 && string(raw) != "null" {
		var single string
		if err := json.Unmarshal(raw, &single); err == nil {
			values = append(values, single)
		} else {
			var list []string
			if err := json.Unmarshal(raw, &list); err != nil {
				return nil, errors.New("invalid aud claim")
			}
			values = append(values, list...)
		}
	}
	if origin != "" {
		values = append(values, origin)
	}
	return values, nil
}

// verifyGatewayToken validates an RS256 gateway access token locally. The
// returned status is 0 on success, 401 for an invalid/expired/revoked token and
// 503 when the key set is not ready.
func verifyGatewayToken(
	token string,
	route Route,
	keys map[string]*rsa.PublicKey,
	revoked map[string]struct{},
	now time.Time,
	skew time.Duration,
) (verifiedClaims, int) {
	if len(keys) == 0 {
		return verifiedClaims{}, 503
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return verifiedClaims{}, 401
	}
	headerBytes, err := decodeJWTBase64(parts[0])
	if err != nil {
		return verifiedClaims{}, 401
	}
	var header gatewayJWTHeader
	if err := json.Unmarshal(headerBytes, &header); err != nil {
		return verifiedClaims{}, 401
	}
	if header.Alg != gatewayJWTAlgorithm || !strings.EqualFold(header.Typ, gatewayJWTHelperType) || header.Kid == "" {
		return verifiedClaims{}, 401
	}
	publicKey, ok := keys[header.Kid]
	if !ok || publicKey == nil {
		return verifiedClaims{}, 401
	}
	signature, err := decodeJWTBase64(parts[2])
	if err != nil {
		return verifiedClaims{}, 401
	}
	signingInput := parts[0] + "." + parts[1]
	digest := sha256.Sum256([]byte(signingInput))
	if err := rsa.VerifyPKCS1v15(publicKey, crypto.SHA256, digest[:], signature); err != nil {
		return verifiedClaims{}, 401
	}
	payloadBytes, err := decodeJWTBase64(parts[1])
	if err != nil {
		return verifiedClaims{}, 401
	}
	var claims gatewayJWTClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return verifiedClaims{}, 401
	}
	if claims.Typ != gatewayJWTClaimType || claims.Iss != gatewayJWTIssuer {
		return verifiedClaims{}, 401
	}
	if claims.Ver != int64(route.AuthVer) || route.AuthVer < 1 {
		return verifiedClaims{}, 401
	}
	if claims.Jti == "" {
		return verifiedClaims{}, 401
	}
	if _, isRevoked := revoked[claims.Jti]; isRevoked {
		return verifiedClaims{}, 401
	}
	nowUnix := now.UTC().Unix()
	skewSeconds := int64(skew / time.Second)
	if skewSeconds < 0 {
		skewSeconds = 0
	}
	if claims.Iat <= 0 || claims.Exp <= 0 {
		return verifiedClaims{}, 401
	}
	if claims.Iat > nowUnix+skewSeconds {
		return verifiedClaims{}, 401
	}
	if nowUnix > claims.Exp+skewSeconds {
		return verifiedClaims{}, 401
	}
	audiences, err := parseAudienceValues(claims.Aud, claims.Origin)
	if err != nil || len(audiences) == 0 {
		return verifiedClaims{}, 401
	}
	for _, audience := range audiences {
		if NormalizeDomain(audience) != route.Domain {
			return verifiedClaims{}, 401
		}
	}
	return verifiedClaims{
		Exp:        claims.Exp,
		Iat:        claims.Iat,
		Jti:        claims.Jti,
		Subject:    claims.Sub,
		Generation: claims.Ug,
	}, 0
}

func validRelativeURI(value string) bool {
	if value == "" || len(value) > 4096 {
		return false
	}
	current := value
	// Mirror Panel's safeLocalPath: reject encoded "//", backslashes, control
	// characters and their nested-encoding variants up to five decode rounds.
	for i := 0; i < 5; i++ {
		if !strings.HasPrefix(current, "/") || strings.HasPrefix(current, "//") || !safeRelativeURI(current) {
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

func safeRelativeURI(value string) bool {
	if strings.ContainsAny(value, "\\\r\n\x00") {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// NormalizeDomain lowercases a host and removes any port and trailing dot.
func NormalizeDomain(host string) string {
	value := strings.TrimSpace(host)
	if value == "" {
		return ""
	}
	if withoutPort, _, err := net.SplitHostPort(value); err == nil && withoutPort != "" {
		value = withoutPort
	}
	for strings.HasSuffix(value, ".") {
		value = strings.TrimSuffix(value, ".")
	}
	return strings.ToLower(value)
}
