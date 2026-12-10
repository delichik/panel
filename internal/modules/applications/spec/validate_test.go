package appspec

import "testing"

func TestValidateRejectsInvalidName(t *testing.T) {
	issues := Validate(Spec{Name: "Bad_Name", Image: "nginx"})
	if !hasIssue(issues, "name") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsMissingImage(t *testing.T) {
	issues := Validate(Spec{Name: "web"})
	if !hasIssue(issues, "image") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateAcceptsCommandWithMultipleItems(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Command: []string{"nginx", "-g", "daemon off;"}})
	if len(issues) != 0 {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestNormalizeDropsBlankCommandItems(t *testing.T) {
	spec := Normalize(Spec{Name: "web", Image: "nginx", Command: []string{" ", " --debug "}})
	if len(spec.Command) != 1 || spec.Command[0] != "--debug" {
		t.Fatalf("command = %#v", spec.Command)
	}
}

func TestNormalizeDefaultsRestartPolicyToNo(t *testing.T) {
	spec := Normalize(Spec{Name: "web", Image: "nginx"})
	if spec.Restart.Policy != "no" {
		t.Fatalf("restart policy = %q, want no", spec.Restart.Policy)
	}
}

func TestValidateRejectsInvalidPortRange(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Ports: []Port{{Label: "http", To: 70000}}})
	if !hasIssue(issues, "ports[0].to") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsCheckReferencingMissingPort(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Checks: []Check{{Name: "http", Type: "http", Port: "admin"}}})
	if !hasIssue(issues, "checks[0].port") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsServiceReferencingMissingPort(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Services: []Service{{Name: "web", Port: "admin"}}})
	if !hasIssue(issues, "services[0].port") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsRelativeVolumeTarget(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Volumes: []Volume{{Source: "data", Target: "var/www"}}})
	if !hasIssue(issues, "volumes[0].target") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsInvalidMountSource(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Mounts: []Mount{{Type: "file", Source: "../secret", Target: "/etc/secret"}}})
	if !hasIssue(issues, "mounts[0].source") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsInvalidRestartPolicy(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Restart: Restart{Policy: "sometimes"}})
	if !hasIssue(issues, "restart.policy") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestDecodeYAMLReturnsIssueForMalformedYAML(t *testing.T) {
	_, issues := DecodeYAML("name: [")
	if !hasIssue(issues, "specYaml") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateAcceptsKeyAssetPanelFileSource(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Mounts: []Mount{{
			Type:   "panel_file",
			Source: "key_asset:key_1:ssh_public_key",
			Target: "/etc/ssh/key.pub",
		}},
	})
	if len(issues) != 0 {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateAcceptsCertificatePanelFileSource(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Mounts: []Mount{{
			Type:   "panel_file",
			Source: "certificate:cert_1:private_key",
			Target: "/etc/ssl/private/key.pem",
		}},
	})
	if len(issues) != 0 {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsInvalidCertificatePanelFileKind(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Mounts: []Mount{{
			Type:   "panel_file",
			Source: "certificate:cert_1:public_key",
			Target: "/etc/ssl/public.pem",
		}},
	})
	if !hasIssue(issues, "mounts[0].source") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateMountOwnershipAndPermissions(t *testing.T) {
	negative := -1
	issues := Validate(Spec{Name: "web", Image: "nginx", Mounts: []Mount{{Type: "persistent", Source: "data", Target: "/data", UID: &negative, Mode: "bad"}}})
	if !hasIssue(issues, "mounts[0].uid") || !hasIssue(issues, "mounts[0].mode") {
		t.Fatalf("issues = %#v", issues)
	}

	uid := 1000
	issues = Validate(Spec{Name: "web", Image: "nginx", Mounts: []Mount{{Type: "host", Source: "/srv/data", Target: "/data", UID: &uid}}})
	if !hasIssue(issues, "mounts[0]") {
		t.Fatalf("issues = %#v", issues)
	}

	issues = Validate(Spec{Name: "web", Image: "nginx", Mounts: []Mount{{Type: "panel_file", Source: "certificate:cert_1:certificate", Target: "/cert.pem", Mode: "0755"}}})
	if !hasIssue(issues, "mounts[0]") {
		t.Fatalf("issues = %#v", issues)
	}

	gid := 1001
	issues = Validate(Spec{Name: "web", Image: "nginx", Mounts: []Mount{
		{Type: "persistent", Source: "data", Target: "/data", UID: &uid, Mode: "0755"},
		{Type: "file", Source: "bin/start.sh", Target: "/usr/local/bin/start.sh", UID: &uid, GID: &gid, Mode: "0755"},
		{Type: "panel_file", Source: "certificate:cert_1:certificate", Target: "/cert.pem", UID: &uid, GID: &gid},
	}})
	if len(issues) != 0 {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsDuplicateStaticPorts(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Ports: []Port{
			{Label: "http", To: 80, Static: 8080},
			{Label: "admin", To: 81, Static: 8080},
		},
	})
	if !hasIssue(issues, "ports[1].static") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestNormalizeCanonicalizesPortProtocolsForHashing(t *testing.T) {
	spec := Normalize(Spec{Ports: []Port{{Protocol: " TCP "}, {Protocol: " UDP "}}})
	if spec.Ports[0].Protocol != "" || spec.Ports[1].Protocol != "udp" {
		t.Fatalf("protocols = %#v", spec.Ports)
	}
}

func TestValidateRejectsInvalidPortProtocol(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Ports: []Port{{Label: "http", To: 80, Protocol: "sctp"}}})
	if !hasIssue(issues, "ports[0].protocol") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRequiresStaticPortForFirewallAccess(t *testing.T) {
	issues := Validate(Spec{Name: "web", Image: "nginx", Ports: []Port{{Label: "http", To: 80, OpenFirewall: true}}})
	if !hasIssue(issues, "ports[0].openFirewall") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateStaticPortDuplicatesAreProtocolSpecific(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Ports: []Port{
			{Label: "http", To: 80, Static: 8080},
			{Label: "dns", To: 53, Static: 8080, Protocol: "udp"},
		},
	})
	if len(issues) != 0 {
		t.Fatalf("tcp and udp may share a static port: %#v", issues)
	}

	issues = Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Ports: []Port{
			{Label: "http", To: 80, Static: 8080},
			{Label: "admin", To: 81, Static: 8080, Protocol: " TCP "},
		},
	})
	if !hasIssue(issues, "ports[1].static") {
		t.Fatalf("canonical tcp duplicate was not rejected: %#v", issues)
	}
}

func TestValidateRejectsInvalidEnvKeys(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Env:   map[string]string{"": "x", "a=b": "y", "OK": "z"},
	})
	if !hasIssue(issues, "env") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsMountTargetRoot(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Mounts: []Mount{{
			Type:   "volume",
			Source: "data",
			Target: "/",
		}},
	})
	if !hasIssue(issues, "mounts[0].target") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateRejectsInvalidVolumeName(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Volumes: []Volume{{
			Source: "../data",
			Target: "/data",
		}},
	})
	if !hasIssue(issues, "volumes[0].source") {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestValidateAcceptsValidVolumeName(t *testing.T) {
	issues := Validate(Spec{
		Name:  "web",
		Image: "nginx",
		Volumes: []Volume{{
			Source: "web-data.v1",
			Target: "/data",
		}},
	})
	if len(issues) != 0 {
		t.Fatalf("issues = %#v", issues)
	}
}

func TestNormalizeEntrypointAndWorkdir(t *testing.T) {
	spec := Normalize(Spec{
		Name:       "web",
		Image:      "nginx",
		Entrypoint: []string{" ", " /bin/sh ", "-c"},
		Workdir:    "  /app/service  ",
	})
	if len(spec.Entrypoint) != 2 || spec.Entrypoint[0] != "/bin/sh" || spec.Entrypoint[1] != "-c" {
		t.Fatalf("entrypoint = %#v", spec.Entrypoint)
	}
	if spec.Workdir != "/app/service" {
		t.Fatalf("workdir = %q, want /app/service", spec.Workdir)
	}
}

func TestValidateWorkdir(t *testing.T) {
	if issues := Validate(Spec{Name: "web", Image: "nginx", Workdir: ""}); len(issues) != 0 {
		t.Fatalf("empty workdir should be valid: %#v", issues)
	}
	if issues := Validate(Spec{Name: "web", Image: "nginx", Workdir: "/app"}); len(issues) != 0 {
		t.Fatalf("absolute workdir should be valid: %#v", issues)
	}
	if issues := Validate(Spec{Name: "web", Image: "nginx", Workdir: "/"}); len(issues) != 0 {
		t.Fatalf("root workdir should be valid: %#v", issues)
	}
	if issues := Validate(Spec{Name: "web", Image: "nginx", Workdir: "app/sub"}); !hasIssue(issues, "workdir") {
		t.Fatalf("relative workdir should be rejected: %#v", issues)
	}
	if issues := Validate(Spec{Name: "web", Image: "nginx", Workdir: "/app\n/sub"}); !hasIssue(issues, "workdir") {
		t.Fatalf("newline workdir should be rejected: %#v", issues)
	}
}

func hasIssue(issues []Issue, field string) bool {
	for _, issue := range issues {
		if issue.Field == field {
			return true
		}
	}
	return false
}
