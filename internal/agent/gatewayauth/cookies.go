package gatewayauth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
)

type parsedRequestCookies struct {
	business  []string
	pgw       map[string]string
	pgwCount  int
	duplicate bool
	tooMany   bool
}

// parseRequestCookies splits raw Cookie headers, applies the PGW cookie count
// and duplicate-name limits, and collects business cookies verbatim so they can
// be forwarded upstream without the gateway-owned cookies.
func parseRequestCookies(values []string) parsedRequestCookies {
	out := parsedRequestCookies{pgw: make(map[string]string)}
	for _, header := range values {
		for _, part := range strings.Split(header, ";") {
			raw := strings.TrimSpace(part)
			if raw == "" {
				continue
			}
			name := raw
			value := ""
			if index := strings.IndexByte(raw, '='); index >= 0 {
				name = strings.TrimSpace(raw[:index])
				value = strings.TrimSpace(raw[index+1:])
			}
			if IsGatewayCookie(name) {
				out.pgwCount++
				if out.pgwCount > MaxGatewayCookies {
					out.tooMany = true
				}
				if _, exists := out.pgw[name]; exists {
					out.duplicate = true
				} else {
					out.pgw[name] = value
				}
				continue
			}
			out.business = append(out.business, raw)
		}
	}
	return out
}

func (p parsedRequestCookies) upstreamCookie() string {
	return strings.Join(p.business, "; ")
}

type transactionCookie struct {
	TxID     string `json:"txId"`
	State    string `json:"state"`
	Verifier string `json:"verifier"`
}

func encodeTransactionCookie(tx transactionCookie) (string, error) {
	payload, err := json.Marshal(tx)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(payload), nil
}

func decodeTransactionCookie(raw string) (transactionCookie, error) {
	var tx transactionCookie
	if raw == "" || len(raw) > 4096 {
		return tx, errors.New("invalid transaction cookie")
	}
	payload, err := decodeJWTBase64(raw)
	if err != nil {
		return tx, errors.New("invalid transaction cookie")
	}
	if err := json.Unmarshal(payload, &tx); err != nil {
		return tx, errors.New("invalid transaction cookie")
	}
	if tx.TxID == "" || tx.State == "" || tx.Verifier == "" {
		return tx, errors.New("incomplete transaction cookie")
	}
	if len(tx.TxID) > 256 || len(tx.State) > 256 || len(tx.Verifier) > 128 {
		return tx, errors.New("transaction cookie value too long")
	}
	return tx, nil
}

func randomToken(size int) (string, error) {
	buffer := make([]byte, size)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buffer), nil
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
