// Package agent assembles the standalone Panel Agent process.
package agent

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"os"

	agentcontract "panel/internal/agent/contract"
	agentgatewayauth "panel/internal/agent/gatewayauth"
	agentrpc "panel/internal/agent/rpc"
	agentsecurity "panel/internal/agent/security"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
)

type Config struct {
	ListenAddress     string
	CertFile          string
	KeyFile           string
	CAFile            string
	DockerHost        string
	GatewayAuthSocket string
}

func LoadConfig() Config {
	return Config{
		ListenAddress:     envDefault("PANEL_AGENT_LISTEN_ADDRESS", "0.0.0.0:9786"),
		CertFile:          os.Getenv("PANEL_AGENT_CERT_FILE"),
		KeyFile:           os.Getenv("PANEL_AGENT_KEY_FILE"),
		CAFile:            os.Getenv("PANEL_AGENT_CA_FILE"),
		DockerHost:        envDefault("PANEL_AGENT_DOCKER_HOST", agentcontract.DefaultDockerHost),
		GatewayAuthSocket: envDefault(agentgatewayauth.SocketEnv, agentgatewayauth.DefaultSocketPath),
	}
}

type Server struct {
	Addr        string
	grpc        *grpc.Server
	gatewayAuth *agentgatewayauth.Server
}

func NewServer(cfg Config) (*Server, error) {
	if err := agentcontract.ValidateGeneratedHash(); err != nil {
		return nil, err
	}
	tlsConfig, err := serverTLSConfig(cfg)
	if err != nil {
		return nil, err
	}
	grpcServer := grpc.NewServer(
		grpc.Creds(credentials.NewTLS(tlsConfig)),
		grpc.MaxRecvMsgSize(64<<20),
		grpc.MaxSendMsgSize(64<<20),
	)
	gatewayAuthService := agentgatewayauth.NewService()
	handler := agentrpc.NewHandler(agentrpc.HandlerConfig{DockerHost: cfg.DockerHost, GatewayAuth: gatewayAuthService})
	agentrpc.RegisterAgentService(grpcServer, handler)
	agentrpc.RegisterAgentReportService(grpcServer, handler)
	gatewayAuthServer := agentgatewayauth.NewServer(gatewayAuthService, cfg.GatewayAuthSocket)
	return &Server{Addr: cfg.ListenAddress, grpc: grpcServer, gatewayAuth: gatewayAuthServer}, nil
}

func (s *Server) Serve() error {
	// 网关认证 Unix Socket 随 Agent 进程启动；启动失败直接返回错误，
	// 不让 Agent 在缺少本地认证端点的情况下宣告健康（fail-closed）。
	if s.gatewayAuth != nil {
		if err := s.gatewayAuth.Start(); err != nil {
			return err
		}
	}
	listener, err := net.Listen("tcp", s.Addr)
	if err != nil {
		if s.gatewayAuth != nil {
			_ = s.gatewayAuth.Close()
		}
		return err
	}
	err = s.grpc.Serve(listener)
	if err != nil && s.gatewayAuth != nil {
		_ = s.gatewayAuth.Close()
	}
	return err
}

func (s *Server) GracefulStop() {
	if s.gatewayAuth != nil {
		_ = s.gatewayAuth.Close()
	}
	s.grpc.GracefulStop()
}

func envDefault(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func serverTLSConfig(cfg Config) (*tls.Config, error) {
	cert, err := tls.LoadX509KeyPair(cfg.CertFile, cfg.KeyFile)
	if err != nil {
		return nil, err
	}
	caPEM, err := os.ReadFile(cfg.CAFile)
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(caPEM) {
		return nil, errors.New("invalid panel agent ca pem")
	}
	return &tls.Config{
		MinVersion:   tls.VersionTLS12,
		Certificates: []tls.Certificate{cert},
		ClientAuth:   tls.RequireAndVerifyClientCert,
		ClientCAs:    roots,
		// Node certificates carry ServerAuth+ClientAuth; only the Panel client
		// certificate (ClientAuth only) may call the agent.
		VerifyPeerCertificate: agentsecurity.RejectServerAuthClientCertificates,
	}, nil
}
