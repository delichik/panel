package registries

import "time"

const (
	DefaultRegistryID     = "reg_docker_io"
	DefaultRegistryName   = "Docker Hub"
	DefaultRegistryPrefix = "docker.io"
	DockerHubAPIHost      = "registry-1.docker.io"
	DockerHubAuthServer   = "https://index.docker.io/v1/"

	SchemeHTTPS = "https"
	SchemeHTTP  = "http"
)

type ImageRegistry struct {
	ID                       string    `json:"id"`
	Name                     string    `json:"name"`
	Prefix                   string    `json:"prefix"`
	IsDefault                bool      `json:"isDefault"`
	Scheme                   string    `json:"scheme"`
	InsecureSkipVerify       bool      `json:"insecureSkipVerify"`
	CACertPEM                string    `json:"caCertPem"`
	CredentialID             string    `json:"credentialId"`
	CredentialName           string    `json:"credentialName,omitempty"`
	CredentialUsername       string    `json:"credentialUsername,omitempty"`
	MirrorEndpoint           string    `json:"mirrorEndpoint"`
	MirrorScheme             string    `json:"mirrorScheme"`
	MirrorInsecureSkipVerify bool      `json:"mirrorInsecureSkipVerify"`
	MirrorCACertPEM          string    `json:"mirrorCaCertPem"`
	MirrorCredentialID       string    `json:"mirrorCredentialId"`
	MirrorCredentialName     string    `json:"mirrorCredentialName,omitempty"`
	MirrorCredentialUsername string    `json:"mirrorCredentialUsername,omitempty"`
	CreatedAt                time.Time `json:"createdAt"`
	UpdatedAt                time.Time `json:"updatedAt"`
}

type SaveRequest struct {
	Name                     string `json:"name"`
	Prefix                   string `json:"prefix"`
	Scheme                   string `json:"scheme"`
	InsecureSkipVerify       bool   `json:"insecureSkipVerify"`
	CACertPEM                string `json:"caCertPem"`
	CredentialID             string `json:"credentialId"`
	MirrorEndpoint           string `json:"mirrorEndpoint"`
	MirrorScheme             string `json:"mirrorScheme"`
	MirrorInsecureSkipVerify bool   `json:"mirrorInsecureSkipVerify"`
	MirrorCACertPEM          string `json:"mirrorCaCertPem"`
	MirrorCredentialID       string `json:"mirrorCredentialId"`
}

type EndpointTestResult struct {
	OK            bool   `json:"ok"`
	Endpoint      string `json:"endpoint"`
	Scheme        string `json:"scheme"`
	Authenticated bool   `json:"authenticated"`
	LatencyMS     int64  `json:"latencyMs"`
	Error         string `json:"error,omitempty"`
}

type TestResult struct {
	OK      bool                `json:"ok"`
	Primary EndpointTestResult  `json:"primary"`
	Mirror  *EndpointTestResult `json:"mirror,omitempty"`
}

// ParsedImageRef is a canonicalized container image reference.
type ParsedImageRef struct {
	Original      string
	Registry      string // canonical host, e.g. "docker.io", "ghcr.io", "harbor.local:5000"
	APIHost       string // actual HTTP host, e.g. "registry-1.docker.io" for docker.io
	Repository    string // e.g. "library/nginx", "myorg/app"
	Tag           string // e.g. "latest" (empty if digest-only)
	Digest        string // e.g. "sha256:..."
	Pinned        bool
	CanonicalPath string // Registry + "/" + Repository, used for prefix matching
}

// EndpointAuthConfig describes how to reach one registry or mirror host.
type EndpointAuthConfig struct {
	Host               string
	Scheme             string
	InsecureSkipVerify bool
	CACertPEM          string
	Username           string
	Password           string
	ServerAddress      string
}

// ResolvedImageConfig is the per-image resolution result consumed by both
// Panel's RegistryImageResolver and the Agent's ImagePullOptions builder.
type ResolvedImageConfig struct {
	Ref           ParsedImageRef
	Primary       EndpointAuthConfig
	PullReference string // non-empty only when rewritten to a mirror endpoint
	Fallback      *EndpointAuthConfig
}
