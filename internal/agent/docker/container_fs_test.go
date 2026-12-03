package docker

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	agentcontract "panel/internal/agent/contract"
)

func TestPersistentArchiveMissingDirReturnsEmptyZipWithoutMutatingHost(t *testing.T) {
	root := t.TempDir()
	rt := &LocalRuntime{root: root}
	var buf bytes.Buffer
	if err := rt.PersistentArchiveToWriter(context.Background(), "app-empty", &buf); err != nil {
		t.Fatalf("PersistentArchiveToWriter failed: %v", err)
	}
	persistDir := filepath.Join(root, "app-empty", "persistent")
	if _, err := os.Stat(persistDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected missing persistent dir to remain uncreated, got err=%v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatalf("expected valid empty zip, got %v", err)
	}
	if len(zr.File) != 0 {
		t.Fatalf("expected 0 zip entries, got %d", len(zr.File))
	}
}

func TestContainerListDirAndReadFile(t *testing.T) {
	rootfs := t.TempDir()
	outside := t.TempDir()
	outsideSecret := filepath.Join(outside, "secret.txt")
	if err := os.WriteFile(outsideSecret, []byte("host-secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(rootfs, "etc", "nginx"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootfs, "etc", "nginx", "nginx.conf"), []byte("worker_processes auto;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootfs, "README.txt"), []byte("hello world"), 0o644); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		if err := os.Symlink("/etc/nginx/nginx.conf", filepath.Join(rootfs, "nginx-link")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outsideSecret, filepath.Join(rootfs, "escape-link")); err != nil {
			t.Fatal(err)
		}
	}

	rt := &LocalRuntime{
		containerRootfsOverride: func(ctx context.Context, containerName string) (string, error) {
			return rootfs, nil
		},
	}

	// 1. List root directory: dirs sorted before files/symlinks.
	dirRes, err := rt.ContainerListDir(context.Background(), "inst-1", "panel-app-1", "/")
	if err != nil {
		t.Fatalf("ContainerListDir(/) failed: %v", err)
	}
	if dirRes.Path != "/" || dirRes.Truncated {
		t.Fatalf("unexpected dir result: %+v", dirRes)
	}
	if len(dirRes.Entries) < 2 || dirRes.Entries[0].Name != "etc" || dirRes.Entries[0].Type != "dir" {
		t.Fatalf("expected dir 'etc' first, got %+v", dirRes.Entries)
	}

	// 2. Path traversal normalizes safely inside rootfs.
	nested, err := rt.ContainerListDir(context.Background(), "inst-1", "panel-app-1", "/../../etc/nginx")
	if err != nil {
		t.Fatalf("ContainerListDir(/../../etc/nginx) failed: %v", err)
	}
	if nested.Path != "/etc/nginx" || len(nested.Entries) != 1 || nested.Entries[0].Name != "nginx.conf" {
		t.Fatalf("unexpected nested listing: %+v", nested)
	}

	// 3. Listing a regular file fails with ErrContainerPathNotDir.
	if _, err := rt.ContainerListDir(context.Background(), "inst-1", "panel-app-1", "/README.txt"); !errors.Is(err, ErrContainerPathNotDir) {
		t.Fatalf("expected ErrContainerPathNotDir, got %v", err)
	}

	// 4. Streaming read with truncation.
	var meta agentcontract.RuntimeContainerFileMeta
	var out bytes.Buffer
	err = rt.ContainerReadFile(context.Background(), "inst-1", "panel-app-1", "/README.txt", 5, func(m agentcontract.RuntimeContainerFileMeta) error {
		meta = m
		return nil
	}, &out)
	if err != nil {
		t.Fatalf("ContainerReadFile failed: %v", err)
	}
	if !meta.Truncated || meta.Size != 11 || out.String() != "hello" {
		t.Fatalf("unexpected truncated read: meta=%+v body=%q", meta, out.String())
	}

	// 5. Reading a directory fails with ErrContainerNotRegular.
	if err := rt.ContainerReadFile(context.Background(), "inst-1", "panel-app-1", "/etc", 1024, nil, &bytes.Buffer{}); !errors.Is(err, ErrContainerNotRegular) {
		t.Fatalf("expected ErrContainerNotRegular, got %v", err)
	}

	// 6. Escaping symlink cannot read host file outside rootfs.
	if runtime.GOOS != "windows" {
		var leaked bytes.Buffer
		if err := rt.ContainerReadFile(context.Background(), "inst-1", "panel-app-1", "/escape-link", 1024, nil, &leaked); err == nil {
			t.Fatalf("expected escaping symlink read to fail, got body=%q", leaked.String())
		}
	}
}
