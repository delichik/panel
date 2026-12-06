package docker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	agentcontract "panel/internal/agent/contract"
)

const (
	containerListDirMaxEntries     = 5000
	containerReadFileMaxBytes  int64 = 512 << 20
)

var (
	ErrContainerNotRunning = errors.New("container is not running")
	ErrContainerPathNotDir = errors.New("path is not a directory")
	ErrContainerNotRegular = errors.New("path is not a regular file")
)

func normalizeContainerPath(raw string) (cleanAbs string, rel string, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "/", ".", nil
	}
	if strings.ContainsRune(trimmed, 0) || strings.ContainsRune(trimmed, '\\') {
		return "", "", errors.New("container path is invalid")
	}
	if !strings.HasPrefix(trimmed, "/") {
		trimmed = "/" + trimmed
	}
	cleaned := path.Clean(trimmed)
	if !strings.HasPrefix(cleaned, "/") {
		cleaned = "/" + cleaned
	}
	if cleaned == "/" {
		return "/", ".", nil
	}
	return cleaned, strings.TrimPrefix(cleaned, "/"), nil
}

func (r *LocalRuntime) resolveContainerRootfs(ctx context.Context, instanceID, containerName string) (string, string, error) {
	if r == nil {
		return "", "", errors.New("runtime is not configured")
	}
	name := firstNonEmpty(containerName, containerNameForInstance(instanceID))
	if r.containerRootfsOverride != nil {
		dir, err := r.containerRootfsOverride(ctx, name)
		return name, dir, err
	}
	if r.client == nil {
		return "", "", errors.New("runtime is not configured")
	}
	inspected, err := r.client.inspectContainer(ctx, name)
	if err != nil {
		return "", "", err
	}
	if !inspected.State.Running || inspected.State.Pid <= 1 {
		return "", "", ErrContainerNotRunning
	}
	return name, fmt.Sprintf("/proc/%d/root", inspected.State.Pid), nil
}

// ContainerListDir lists one directory inside a running container's root
// filesystem via /proc/<pid>/root confined by os.OpenRoot. It does not require
// any binaries inside the container and never follows symlinks during listing.
func (r *LocalRuntime) ContainerListDir(ctx context.Context, instanceID, containerName, dirPath string) (agentcontract.RuntimeContainerListDirResponse, error) {
	if err := ctx.Err(); err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	cleanAbs, rel, err := normalizeContainerPath(dirPath)
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	resolvedName, rootfsPath, err := r.resolveContainerRootfs(ctx, instanceID, containerName)
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	rootDir, err := os.OpenRoot(rootfsPath)
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	defer rootDir.Close()

	dirFile, err := rootDir.Open(rel)
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	defer dirFile.Close()

	dirInfo, err := dirFile.Stat()
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	if !dirInfo.IsDir() {
		return agentcontract.RuntimeContainerListDirResponse{}, ErrContainerPathNotDir
	}

	dirEntries, err := dirFile.ReadDir(-1)
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}

	entries := make([]agentcontract.RuntimeContainerFileEntry, 0, min(len(dirEntries), containerListDirMaxEntries))
	for _, de := range dirEntries {
		if err := ctx.Err(); err != nil {
			return agentcontract.RuntimeContainerListDirResponse{}, err
		}
		name := de.Name()
		entryRel := name
		if rel != "." {
			entryRel = rel + "/" + name
		}
		info, lerr := rootDir.Lstat(entryRel)
		if lerr != nil {
			if errors.Is(lerr, os.ErrNotExist) {
				continue
			}
			// Fallback to DirEntry.Info when individual entry cannot be lstat'd
			info, lerr = de.Info()
			if lerr != nil {
				continue
			}
		}
		mode := info.Mode()
		entryType := "other"
		linkTarget := ""
		switch {
		case mode&os.ModeSymlink != 0:
			entryType = "symlink"
			if target, rerr := rootDir.Readlink(entryRel); rerr == nil {
				linkTarget = target
			}
		case mode.IsDir():
			entryType = "dir"
		case mode.IsRegular():
			entryType = "file"
		}
		entryPath := "/" + name
		if cleanAbs != "/" {
			entryPath = cleanAbs + "/" + name
		}
		entries = append(entries, agentcontract.RuntimeContainerFileEntry{
			Name:       name,
			Path:       entryPath,
			Type:       entryType,
			Size:       info.Size(),
			Mode:       mode.String(),
			ModTime:    info.ModTime().UTC(),
			LinkTarget: linkTarget,
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		iDir := entries[i].Type == "dir"
		jDir := entries[j].Type == "dir"
		if iDir != jDir {
			return iDir
		}
		li := strings.ToLower(entries[i].Name)
		lj := strings.ToLower(entries[j].Name)
		if li != lj {
			return li < lj
		}
		return entries[i].Name < entries[j].Name
	})

	truncated := false
	if len(entries) > containerListDirMaxEntries {
		entries = entries[:containerListDirMaxEntries]
		truncated = true
	}

	return agentcontract.RuntimeContainerListDirResponse{
		InstanceID:    instanceID,
		ContainerName: resolvedName,
		Path:          cleanAbs,
		Entries:       entries,
		Truncated:     truncated,
	}, nil
}

// ContainerReadFile streams a single regular file from a running container's
// root filesystem via /proc/<pid>/root confined by os.OpenRoot. Symlinks are
// resolved strictly inside the container rootfs; non-regular files (directories,
// FIFOs, sockets, device nodes) are rejected.
func (r *LocalRuntime) ContainerReadFile(
	ctx context.Context,
	instanceID, containerName, filePath string,
	maxBytes int64,
	onMeta func(agentcontract.RuntimeContainerFileMeta) error,
	dst io.Writer,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	cleanAbs, rel, err := normalizeContainerPath(filePath)
	if err != nil {
		return err
	}
	if rel == "." {
		return ErrContainerNotRegular
	}
	if maxBytes <= 0 || maxBytes > containerReadFileMaxBytes {
		maxBytes = containerReadFileMaxBytes
	}

	_, rootfsPath, err := r.resolveContainerRootfs(ctx, instanceID, containerName)
	if err != nil {
		return err
	}
	rootDir, err := os.OpenRoot(rootfsPath)
	if err != nil {
		return err
	}
	defer rootDir.Close()

	file, err := rootDir.Open(rel)
	if err != nil {
		return err
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return ErrContainerNotRegular
	}

	meta := agentcontract.RuntimeContainerFileMeta{
		Path:      cleanAbs,
		Name:      filepath.Base(cleanAbs),
		Size:      info.Size(),
		Mode:      info.Mode().String(),
		ModTime:   info.ModTime().UTC(),
		Truncated: info.Size() > maxBytes,
	}
	if onMeta != nil {
		if err := onMeta(meta); err != nil {
			return err
		}
	}

	if _, err := io.Copy(dst, io.LimitReader(file, maxBytes)); err != nil {
		return err
	}
	return nil
}
