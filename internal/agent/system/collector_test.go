package system

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseLoadAverage(t *testing.T) {
	raw := "1.25 0.75 0.50 2/100 123"
	load1, load5, load15 := parseLoadAverage(raw)
	if load1 != 1.25 || load5 != 0.75 || load15 != 0.50 {
		t.Fatalf("unexpected load averages: %v %v %v", load1, load5, load15)
	}
	if got := normalizedLoadAverage(raw); got != "1.25 0.75 0.50" {
		t.Fatalf("normalized load average = %q", got)
	}
}

func TestReadCPUModelIgnoresNumericProcessorID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cpuinfo")
	if err := os.WriteFile(path, []byte("processor\t: 0\nvendor_id\t: GenuineIntel\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if got := readCPUModelFrom(path); got != "unknown" {
		t.Fatalf("expected numeric processor id to be ignored, got %q", got)
	}
}

func TestReadCPUModelPrefersModelName(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cpuinfo")
	if err := os.WriteFile(path, []byte("processor\t: 0\nmodel name\t: Intel(R) Xeon(R)\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if got := readCPUModelFrom(path); got != "Intel(R) Xeon(R)" {
		t.Fatalf("expected model name, got %q", got)
	}
}

func TestReadCPUModelUsesNonNumericProcessorFallback(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cpuinfo")
	if err := os.WriteFile(path, []byte("processor\t: AArch64 Processor rev 4\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if got := readCPUModelFrom(path); got != "AArch64 Processor rev 4" {
		t.Fatalf("expected processor fallback, got %q", got)
	}
}

func TestReadRebootRequired(t *testing.T) {
	origFlag, origPkgs := rebootRequiredPath, rebootRequiredPkgsPath
	t.Cleanup(func() {
		rebootRequiredPath = origFlag
		rebootRequiredPkgsPath = origPkgs
	})

	dir := t.TempDir()
	rebootRequiredPath = filepath.Join(dir, "reboot-required")
	rebootRequiredPkgsPath = filepath.Join(dir, "reboot-required.pkgs")

	if required, pkgs := readRebootRequired(); required || len(pkgs) != 0 {
		t.Fatalf("missing flag file: got (%v, %v), want (false, nil)", required, pkgs)
	}

	if err := os.WriteFile(rebootRequiredPath, []byte("*** System restart required ***\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if required, pkgs := readRebootRequired(); !required || len(pkgs) != 0 {
		t.Fatalf("flag without pkgs file: got (%v, %v), want (true, nil)", required, pkgs)
	}

	if err := os.WriteFile(rebootRequiredPkgsPath, []byte("\nlinux-image-6.8.0\n  \nlibc6\nlinux-image-6.8.0\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	required, pkgs := readRebootRequired()
	if !required {
		t.Fatal("expected required=true")
	}
	if len(pkgs) != 2 || pkgs[0] != "linux-image-6.8.0" || pkgs[1] != "libc6" {
		t.Fatalf("unexpected pkgs: %#v", pkgs)
	}
}
