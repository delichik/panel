package rpc

import (
	"errors"

	agentgatewayauth "panel/internal/agent/gatewayauth"
	agentpb "panel/internal/agent/pb"
)

var errGatewayAuthQueueFull = errors.New("gateway auth report queue is full")

func gatewayAuthConfigFromPB(cfg *agentpb.AgentGatewayAuthConfig) agentgatewayauth.Config {
	if cfg == nil {
		return agentgatewayauth.Config{}
	}
	out := agentgatewayauth.Config{
		PolicyHash:                      cfg.PolicyHash,
		RevokedJTIs:                     append([]string(nil), cfg.RevokedJtis...),
		PanelTimeUnix:                   cfg.PanelTimeUnix,
		PanelAuthorizeURL:               cfg.PanelAuthorizeUrl,
		ServiceTokenOfflineGraceSeconds: cfg.ServiceTokenOfflineGraceSeconds,
	}
	for _, route := range cfg.Routes {
		if route == nil {
			continue
		}
		out.Routes = append(out.Routes, agentgatewayauth.Route{
			Domain:        route.Domain,
			AuthVer:       int(route.AuthVer),
			StrictOffline: route.StrictOffline,
			CookieName:    route.CookieName,
		})
	}
	for _, key := range cfg.Keys {
		if key == nil {
			continue
		}
		out.Keys = append(out.Keys, agentgatewayauth.Key{
			KID:          key.Kid,
			PublicKeyPEM: key.PublicKeyPem,
		})
	}
	for _, token := range cfg.ServiceTokens {
		if token == nil {
			continue
		}
		out.ServiceTokens = append(out.ServiceTokens, agentgatewayauth.ServiceToken{
			ID:            token.Id,
			Domain:        token.Domain,
			TokenHash:     token.TokenHash,
			ExpiresAtUnix: token.ExpiresAtUnix,
		})
	}
	return out
}

func gatewayAuthResponseFromPB(response *agentpb.AgentGatewayAuthResponse) agentgatewayauth.Response {
	if response == nil {
		return agentgatewayauth.Response{}
	}
	return agentgatewayauth.Response{
		RequestID:     response.RequestId,
		OK:            response.Ok,
		Error:         response.Error,
		TxID:          response.TxId,
		AccessToken:   response.AccessToken,
		ExpiresAtUnix: response.ExpiresAtUnix,
		AuthVer:       int(response.AuthVer),
		CookieName:    response.CookieName,
		MaxAgeSeconds: int(response.MaxAgeSeconds),
		RedirectURI:   response.RedirectUri,
	}
}

func gatewayAuthReportToPB(report agentgatewayauth.Report) *agentpb.AgentGatewayAuthReport {
	out := &agentpb.AgentGatewayAuthReport{}
	for _, request := range report.Requests {
		out.Requests = append(out.Requests, &agentpb.AgentGatewayAuthRequest{
			RequestId:     request.RequestID,
			Kind:          request.Kind,
			ServerId:      request.ServerID,
			Domain:        request.Domain,
			OriginalUri:   request.OriginalURI,
			State:         request.State,
			CodeChallenge: request.CodeChallenge,
			TxId:          request.TxID,
			Code:          request.Code,
			CodeVerifier:  request.CodeVerifier,
		})
	}
	if report.Ack != nil {
		ack := &agentpb.AgentGatewayAuthAck{
			PolicyHash: report.Ack.PolicyHash,
			Error:      report.Ack.Error,
		}
		for _, applied := range report.Ack.Applied {
			ack.Applied = append(ack.Applied, &agentpb.AgentGatewayAuthAppliedVersion{
				Domain:  applied.Domain,
				AuthVer: int32(applied.AuthVer),
			})
		}
		out.Ack = ack
	}
	if len(out.Requests) == 0 && out.Ack == nil {
		return nil
	}
	return out
}
