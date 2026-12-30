package auth

import (
	"context"
	"strings"
	"time"

	"panel/internal/modules/gatewayauth"
)

// ValidateGatewaySSO 校验网关统一认证使用的 Panel SSO Cookie。仅接受常规
// session JWT（临时访问凭证不设 SSO Cookie，也不被接受）；签名、密钥代数、
// 用户代数、过期与 active 状态与普通会话一致。mustChangePassword 不阻断
// 网关授权，与普通会话校验保持一致。
func (s *Service) ValidateGatewaySSO(ctx context.Context, token string) (gatewayauth.SessionInfo, bool) {
	token = strings.TrimSpace(token)
	if token == "" || strings.HasPrefix(token, credentialTokenPrefix) {
		return gatewayauth.SessionInfo{}, false
	}
	claims, ok := s.verifyJWT(token)
	if !ok || claims.Subject == "" || claims.Kind != "session" || tokenExpired(claims.ExpiresAt) {
		return gatewayauth.SessionInfo{}, false
	}
	keyGen, err := s.keyGeneration(ctx)
	if err != nil || claims.KeyGeneration != keyGen {
		return gatewayauth.SessionInfo{}, false
	}
	entry, err := s.resolveSession(ctx, claims.Subject)
	if err != nil || entry.Status != "active" || entry.Generation != claims.UserGeneration {
		return gatewayauth.SessionInfo{}, false
	}
	info := gatewayauth.SessionInfo{
		UserID:     entry.UserID,
		Username:   entry.Username,
		Generation: entry.Generation,
	}
	if claims.ExpiresAt > 0 {
		info.ExpiresAt = time.Unix(claims.ExpiresAt, 0).UTC()
	}
	return info, true
}
