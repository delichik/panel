package client

import agentpb "panel/internal/agent/pb"

func gatewayAuthConfigToPB(cfg *GatewayAuthReportConfig, nowUnix int64) *agentpb.AgentGatewayAuthConfig {
	if cfg == nil {
		return nil
	}
	out := &agentpb.AgentGatewayAuthConfig{
		PolicyHash:                      cfg.PolicyHash,
		RevokedJtis:                     append([]string(nil), cfg.RevokedJTIs...),
		PanelTimeUnix:                   nowUnix,
		PanelAuthorizeUrl:               cfg.PanelAuthorizeURL,
		ServiceTokenOfflineGraceSeconds: cfg.ServiceTokenOfflineGraceSeconds,
	}
	for _, route := range cfg.Routes {
		out.Routes = append(out.Routes, &agentpb.AgentGatewayAuthRoute{
			Domain:        route.Domain,
			AuthVer:       int32(route.AuthVer),
			StrictOffline: route.StrictOffline,
			CookieName:    route.CookieName,
		})
	}
	for _, key := range cfg.Keys {
		out.Keys = append(out.Keys, &agentpb.AgentGatewayAuthKey{
			Kid:          key.KID,
			PublicKeyPem: key.PublicKeyPEM,
		})
	}
	for _, token := range cfg.ServiceTokens {
		out.ServiceTokens = append(out.ServiceTokens, &agentpb.AgentGatewayAuthServiceToken{
			Id:            token.ID,
			Domain:        token.Domain,
			TokenHash:     token.TokenHash,
			ExpiresAtUnix: token.ExpiresAtUnix,
		})
	}
	return out
}

func gatewayAuthRequestFromPB(item *agentpb.AgentGatewayAuthRequest) GatewayAuthRequest {
	if item == nil {
		return GatewayAuthRequest{}
	}
	return GatewayAuthRequest{
		RequestID:     item.RequestId,
		Kind:          item.Kind,
		ServerID:      item.ServerId,
		Domain:        item.Domain,
		OriginalURI:   item.OriginalUri,
		State:         item.State,
		CodeChallenge: item.CodeChallenge,
		TxID:          item.TxId,
		Code:          item.Code,
		CodeVerifier:  item.CodeVerifier,
	}
}

func gatewayAuthResponseToPB(response GatewayAuthResponse) *agentpb.AgentGatewayAuthResponse {
	return &agentpb.AgentGatewayAuthResponse{
		RequestId:     response.RequestID,
		Ok:            response.OK,
		Error:         response.Error,
		TxId:          response.TxID,
		AccessToken:   response.AccessToken,
		ExpiresAtUnix: response.ExpiresAtUnix,
		AuthVer:       int32(response.AuthVer),
		CookieName:    response.CookieName,
		MaxAgeSeconds: int32(response.MaxAgeSeconds),
		RedirectUri:   response.RedirectURI,
	}
}
