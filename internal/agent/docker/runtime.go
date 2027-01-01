package docker

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	goruntime "runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/agent/nfsvol"
	"panel/internal/modules/applications/runtime"
	"panel/internal/platform/logging"

	"go.uber.org/zap"
)

const defaultRuntimeRoot = "/opt/panel/apps"
const dockerImagePullTimeout = 15 * time.Minute
const managedBridgeNetwork = "panel-apps"
const managedFilesManifestPath = "managed-files.json"
const appliedStatePath = "applied-state.json"
const maxRuntimeCommandOutput = 1024 * 1024
const managedDirectoryMode = 0o755

const (
	managedArchiveMaxFiles     = 10000
	managedArchiveMaxDepth     = 32
	managedArchiveMaxExtracted = int64(256 << 20)
	managedArchiveMaxRatio     = int64(100)
)

const (
	labelManagedFilesHash   = "panel.application.managed_files.hash"
	labelManagedFilesDrift  = "panel.application.managed_files.drift"
	labelManagedFilesError  = "panel.application.managed_files.error"
	labelGeneration         = "panel.application.generation"
	labelSpecHash           = "panel.application.spec.hash"
	labelApplyMode          = "panel.application.apply.mode"
	labelStorageNFS         = "panel.storage.nfs"
	labelStorageApplication = "panel.storage.application"
)

type LocalRuntime struct {
	dockerHost              string
	root                    string
	client                  *dockerAPIClient
	containerRootfsOverride func(ctx context.Context, containerName string) (string, error)
	// imageUsers caches immutable image-default-user resolutions. The key is
	// the image ID plus the raw Config.User value.
	imageUsers sync.Map
	// chownPath is overridable in tests; production uses os.Chown.
	chownPath func(path string, uid, gid int) error
}

func NewLocalRuntime(dockerHost string) (*LocalRuntime, error) {
	dockerHost = strings.TrimSpace(dockerHost)
	if dockerHost == "" {
		dockerHost = agentcontract.DefaultDockerHost
	}
	client, err := newDockerAPIClient(dockerHost)
	if err != nil {
		return nil, err
	}
	return &LocalRuntime{dockerHost: dockerHost, root: defaultRuntimeRoot, client: client}, nil
}

// ApplicationHome returns the application workspace root directory.
func (r *LocalRuntime) ApplicationHome(applicationID string) (string, error) {
	if r == nil || r.client == nil {
		return "", errors.New("runtime is not configured")
	}
	return safeApplicationRootDir(r.root, applicationID)
}

// InstanceDir returns the node-local application workspace. An application
// has at most one instance on a node, so the instance ID is validated but is
// intentionally not encoded into the filesystem layout.
func (r *LocalRuntime) InstanceDir(applicationID, instanceID string) (string, error) {
	if r == nil || r.client == nil {
		return "", errors.New("runtime is not configured")
	}
	return safeApplicationInstanceDir(r.root, applicationID, instanceID)
}

// PersistentDir returns the application persistent data directory.
func (r *LocalRuntime) PersistentDir(applicationID string) (string, error) {
	if r == nil || r.client == nil {
		return "", errors.New("runtime is not configured")
	}
	return safeApplicationRuntimeDir(r.root, applicationID, "persistent")
}

func (r *LocalRuntime) DockerHealth(ctx context.Context) agentcontract.DockerHealth {
	if r == nil || r.client == nil {
		return agentcontract.DockerHealth{Host: agentcontract.DefaultDockerHost, Status: agentcontract.StatusUnavailable, Error: "runtime is not configured"}
	}
	if err := r.client.ping(ctx); err != nil {
		return agentcontract.DockerHealth{Host: r.dockerHost, Status: agentcontract.StatusUnavailable, Error: err.Error()}
	}
	return agentcontract.DockerHealth{Host: r.dockerHost, Status: "ok"}
}

func (r *LocalRuntime) Stop(ctx context.Context, req agentcontract.RuntimeStopRequest) (agentcontract.RuntimeInstanceResponse, error) {
	if r == nil || r.client == nil {
		return agentcontract.RuntimeInstanceResponse{}, errors.New("runtime is not configured")
	}
	name := firstNonEmpty(req.ContainerName, containerNameForInstance(req.InstanceID))
	if err := r.client.stopContainer(ctx, name, 10); err != nil && !isDockerNotFound(err) {
		return agentcontract.RuntimeInstanceResponse{}, err
	}
	if err := r.client.removeContainer(ctx, name, true); err != nil && !isDockerNotFound(err) {
		return agentcontract.RuntimeInstanceResponse{}, err
	}
	if req.Purge {
		_ = r.cleanupNFSVolumes(ctx, req.ApplicationID)
		if req.RemoveApplicationData {
			appDir, err := safeApplicationRootDir(r.root, req.ApplicationID)
			if err != nil {
				return agentcontract.RuntimeInstanceResponse{}, err
			}
			if err := os.RemoveAll(appDir); err != nil {
				return agentcontract.RuntimeInstanceResponse{}, err
			}
		} else {
			if err := r.removeApplicationWorkspace(req.ApplicationID, req.InstanceID); err != nil {
				return agentcontract.RuntimeInstanceResponse{}, err
			}
		}
	}
	status := appruntime.StatusStopped
	if req.Purge {
		status = "purged"
	}
	return agentcontract.RuntimeInstanceResponse{InstanceID: req.InstanceID, ContainerName: name, Status: status, ObservedAt: time.Now().UTC()}, nil
}

func (r *LocalRuntime) Restart(ctx context.Context, req agentcontract.RuntimeRestartRequest) (agentcontract.RuntimeInstanceResponse, error) {
	if r == nil || r.client == nil {
		return agentcontract.RuntimeInstanceResponse{}, errors.New("runtime is not configured")
	}
	name := firstNonEmpty(req.ContainerName, containerNameForInstance(req.InstanceID))
	if err := r.client.restartContainer(ctx, name, 10); err != nil {
		return agentcontract.RuntimeInstanceResponse{}, err
	}
	status, err := r.Status(ctx, req.InstanceID, name, "")
	if err != nil {
		return agentcontract.RuntimeInstanceResponse{}, err
	}
	return agentcontract.RuntimeInstanceResponse{InstanceID: req.InstanceID, ContainerName: name, ContainerID: status.ContainerID, Status: status.Status, ObservedAt: status.ObservedAt}, nil
}

func (r *LocalRuntime) Status(ctx context.Context, instanceID, containerName, serverID string) (appruntime.InstanceStatus, error) {
	status, _, err := r.StatusWithVersion(ctx, instanceID, containerName, serverID, nil)
	return status, err
}

// StatusWithVersion 在运行状态之外可选地执行 versionCommand（例如 `nginx -v`）
// 并解析容器内实际版本。版本采集是观测行为：命令缺失、容器未运行、exec 失败
// 或超时都只返回空版本，绝不改变状态查询本身的成功/失败语义。
func (r *LocalRuntime) StatusWithVersion(ctx context.Context, instanceID, containerName, serverID string, versionCommand []string) (appruntime.InstanceStatus, string, error) {
	if r == nil || r.client == nil {
		return appruntime.InstanceStatus{}, "", errors.New("runtime is not configured")
	}
	if containerName == "" {
		containerName = containerNameForInstance(instanceID)
	}
	inspect, err := r.client.inspectContainer(ctx, containerName)
	now := time.Now().UTC()
	if err != nil {
		if isDockerNotFound(err) {
			return appruntime.InstanceStatus{
				InstanceID:    instanceID,
				ServerID:      serverID,
				ContainerName: containerName,
				Status:        appruntime.StatusMissing,
				DesiredState:  appruntime.DesiredRunning,
				ObservedAt:    now,
			}, "", nil
		}
		return appruntime.InstanceStatus{}, "", err
	}
	status := dockerStateToRuntime(inspect.State.Status, inspect.State.Running, inspect.State.ExitCode)
	imageVersion := ""
	if status == appruntime.StatusRunning && len(versionCommand) > 0 {
		imageVersion = r.runningContainerImageVersion(ctx, firstNonEmpty(strings.TrimPrefix(inspect.Name, "/"), containerName), versionCommand)
	}
	return appruntime.InstanceStatus{
		InstanceID:    instanceID,
		ServerID:      serverID,
		ContainerName: strings.TrimPrefix(inspect.Name, "/"),
		ContainerID:   inspect.ID,
		Status:        status,
		DesiredState:  appruntime.DesiredRunning,
		Image:         inspect.Config.Image,
		StartedAt:     inspect.State.StartedAt,
		FinishedAt:    inspect.State.FinishedAt,
		ExitCode:      inspect.State.ExitCode,
		LastError:     inspect.State.Error,
		ObservedAt:    now,
	}, imageVersion, nil
}

func (r *LocalRuntime) Logs(ctx context.Context, instanceID, containerName string, tail int) (string, error) {
	if r == nil || r.client == nil {
		return "", errors.New("runtime is not configured")
	}
	return r.client.containerLogs(ctx, firstNonEmpty(containerName, containerNameForInstance(instanceID)), normalizeLogTail(tail))
}

func (r *LocalRuntime) Containers(ctx context.Context) ([]agentcontract.DockerContainer, error) {
	if r == nil || r.client == nil {
		return nil, errors.New("runtime is not configured")
	}
	items, err := r.client.listContainers(ctx)
	if err != nil {
		return nil, err
	}
	for i := range items {
		appID := strings.TrimSpace(items[i].Labels["panel.application.id"])
		instanceID := strings.TrimSpace(items[i].Labels["panel.application.instance.id"])
		if items[i].Labels["panel.application.managed"] != "true" || appID == "" || instanceID == "" {
			continue
		}
		if items[i].Labels == nil {
			items[i].Labels = map[string]string{}
		}
		hash, drifted, err := r.managedFilesDrift(appID, instanceID)
		if hash != "" {
			items[i].Labels[labelManagedFilesHash] = hash
		}
		if drifted {
			items[i].Labels[labelManagedFilesDrift] = "true"
		}
		if err != nil {
			items[i].Labels[labelManagedFilesError] = err.Error()
		}
		if state, err := r.readAppliedState(appID, instanceID); err == nil && state.matches(items[i]) {
			items[i].Labels[labelGeneration] = strconv.Itoa(state.Generation)
			items[i].Labels[labelSpecHash] = state.SpecHash
			items[i].Labels[labelApplyMode] = state.ApplyMode
		}
	}
	return items, nil
}

func (r *LocalRuntime) ContainerEvents(ctx context.Context) (<-chan struct{}, <-chan error) {
	events := make(chan struct{}, 16)
	errs := make(chan error, 1)
	go func() {
		defer close(events)
		defer close(errs)
		if r == nil || r.client == nil {
			errs <- errors.New("runtime is not configured")
			return
		}
		if err := r.client.watchContainerEvents(ctx, events); err != nil && ctx.Err() == nil {
			errs <- err
		}
	}()
	return events, errs
}

func (r *LocalRuntime) ImageEvents(ctx context.Context) (<-chan struct{}, <-chan error) {
	events := make(chan struct{}, 16)
	errs := make(chan error, 1)
	go func() {
		defer close(events)
		defer close(errs)
		if r == nil || r.client == nil {
			errs <- errors.New("runtime is not configured")
			return
		}
		if err := r.client.watchImageEvents(ctx, events); err != nil && ctx.Err() == nil {
			errs <- err
		}
	}()
	return events, errs
}

func (r *LocalRuntime) ContainerLogs(ctx context.Context, id string, tail int) (string, error) {
	if r == nil || r.client == nil {
		return "", errors.New("runtime is not configured")
	}
	return r.client.containerLogs(ctx, id, normalizeLogTail(tail))
}

const (
	persistentArchiveMaxBytes int64 = 2 << 30
	persistentArchiveMaxFiles       = 100000
)

func (r *LocalRuntime) PersistentArchive(ctx context.Context, applicationID string) ([]byte, error) {
	var buf bytes.Buffer
	if err := r.PersistentArchiveToWriter(ctx, applicationID, &buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// PersistentArchiveToWriter streams the application's persistent directory as a
// zip archive into dst. It never follows symlinks, tolerates transient files
// removed by a running container mid-walk, and returns an empty valid zip when
// the persistent directory has not been created yet (without mutating host
// directory permissions via MkdirAll).
func (r *LocalRuntime) PersistentArchiveToWriter(ctx context.Context, applicationID string, dst io.Writer) error {
	if r == nil {
		return errors.New("runtime is not configured")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := r.migrateLegacyPersistentWorkspace(applicationID); err != nil {
		return err
	}
	dir, err := safeApplicationRuntimeDir(r.root, applicationID, "persistent")
	if err != nil {
		return err
	}

	zw := zip.NewWriter(dst)
	rootDir, err := os.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return zw.Close()
		}
		_ = zw.Close()
		return err
	}
	defer rootDir.Close()

	var totalBytes int64
	entries := 0
	walkErr := filepath.WalkDir(dir, func(filePath string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if filePath == dir {
			return nil
		}
		// Never follow symlinks or read non-regular files (FIFOs, devices, sockets)
		// from container-writable persistent volumes. When d_type is DT_UNKNOWN on
		// some filesystems (entryType == 0), fall back to Lstat via entry.Info().
		entryType := entry.Type()
		if entryType == 0 && !entry.IsDir() {
			info, infoErr := entry.Info()
			if infoErr != nil {
				if errors.Is(infoErr, os.ErrNotExist) {
					return nil
				}
				return infoErr
			}
			entryType = info.Mode().Type()
		}
		if entryType&os.ModeSymlink != 0 {
			return nil
		}
		rel, err := filepath.Rel(dir, filePath)
		if err != nil {
			return err
		}
		name := filepath.ToSlash(rel)
		if entry.IsDir() || entryType.IsDir() {
			entries++
			if entries > persistentArchiveMaxFiles {
				return errors.New("persistent archive exceeds file count limit")
			}
			_, err := zw.Create(name + "/")
			return err
		}
		if !entryType.IsRegular() {
			return nil
		}
		entries++
		if entries > persistentArchiveMaxFiles {
			return errors.New("persistent archive exceeds file count limit")
		}
		file, err := rootDir.Open(rel)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			// If a file was concurrently replaced by a symlink (e.g. pointing outside
			// the root), os.OpenRoot rejects it; skip symlinks instead of aborting.
			if linfo, lerr := os.Lstat(filePath); lerr == nil && linfo.Mode()&os.ModeSymlink != 0 {
				return nil
			}
			return err
		}
		info, err := file.Stat()
		if err != nil {
			_ = file.Close()
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if !info.Mode().IsRegular() {
			_ = file.Close()
			return nil
		}
		header, err := zip.FileInfoHeader(info)
		if err != nil {
			_ = file.Close()
			return err
		}
		header.Name = name
		header.Method = zip.Deflate
		writer, err := zw.CreateHeader(header)
		if err != nil {
			_ = file.Close()
			return err
		}
		remaining := persistentArchiveMaxBytes - totalBytes
		if remaining < 0 {
			_ = file.Close()
			return errors.New("persistent archive exceeds size limit")
		}
		written, copyErr := io.Copy(writer, io.LimitReader(file, remaining+1))
		closeErr := file.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		totalBytes += written
		if totalBytes > persistentArchiveMaxBytes {
			return errors.New("persistent archive exceeds size limit")
		}
		return nil
	})
	closeErr := zw.Close()
	if walkErr != nil {
		return walkErr
	}
	return closeErr
}

func (r *LocalRuntime) RestorePersistentArchive(ctx context.Context, applicationID string, content []byte) error {
	if r == nil {
		return errors.New("runtime is not configured")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := r.migrateLegacyPersistentWorkspace(applicationID); err != nil {
		return err
	}
	dir, err := safeApplicationRuntimeDir(r.root, applicationID, "persistent")
	if err != nil {
		return err
	}
	reader, err := zip.NewReader(bytes.NewReader(content), int64(len(content)))
	if err != nil {
		return err
	}
	if len(reader.File) > persistentArchiveMaxFiles {
		return errors.New("persistent archive exceeds file count limit")
	}
	for _, file := range reader.File {
		if err := ctx.Err(); err != nil {
			return err
		}
		if file.Mode()&os.ModeSymlink != 0 {
			return errors.New("persistent archive must not contain symbolic links")
		}
		if _, err := safeArchiveTarget(dir, file.Name); err != nil {
			return err
		}
	}
	// Extract into a sibling temporary directory first so a failed or
	// cancelled restore never destroys the existing persistent data. Only after
	// the new tree is fully extracted is it swapped into place.
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(dir), filepath.Base(dir)+".restore-*")
	if err != nil {
		return err
	}
	keepTmp := false
	defer func() {
		if !keepTmp {
			_ = os.RemoveAll(tmp)
		}
	}()
	var restoredBytes int64
	for _, file := range reader.File {
		if err := ctx.Err(); err != nil {
			return err
		}
		target, err := safeArchiveTarget(tmp, file.Name)
		if err != nil {
			return err
		}
		if file.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o700); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		src, err := file.Open()
		if err != nil {
			return err
		}
		mode := file.FileInfo().Mode()
		if mode == 0 {
			mode = 0o600
		}
		dst, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode.Perm())
		if err != nil {
			_ = src.Close()
			return err
		}
		remaining := persistentArchiveMaxBytes - restoredBytes
		if remaining < 0 {
			_ = src.Close()
			_ = dst.Close()
			return errors.New("persistent archive exceeds size limit")
		}
		written, copyErr := io.Copy(dst, io.LimitReader(src, remaining+1))
		closeSrcErr := src.Close()
		closeDstErr := dst.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeSrcErr != nil {
			return closeSrcErr
		}
		if closeDstErr != nil {
			return closeDstErr
		}
		restoredBytes += written
		if restoredBytes > persistentArchiveMaxBytes {
			return errors.New("persistent archive exceeds size limit")
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Swap: keep the existing directory as a backup until the new tree is in
	// place, then remove the backup.
	backup, err := os.MkdirTemp(filepath.Dir(dir), filepath.Base(dir)+".old-*")
	if err != nil {
		return err
	}
	if err := os.Remove(backup); err != nil {
		return err
	}
	backupExists := false
	if _, statErr := os.Stat(dir); statErr == nil {
		if err := os.Rename(dir, backup); err != nil {
			return err
		}
		backupExists = true
	} else if !os.IsNotExist(statErr) {
		return statErr
	}
	if err := os.Rename(tmp, dir); err != nil {
		if backupExists {
			_ = os.Rename(backup, dir)
		}
		return err
	}
	keepTmp = true
	if backupExists {
		_ = os.RemoveAll(backup)
	}
	return nil
}

func (r *LocalRuntime) ContainerStart(ctx context.Context, id string) error {
	return r.client.startContainer(ctx, id)
}

func (r *LocalRuntime) ContainerStop(ctx context.Context, id string) error {
	err := r.client.stopContainer(ctx, id, 10)
	if isDockerNotModified(err) || isDockerNotFound(err) {
		return nil
	}
	return err
}

func (r *LocalRuntime) ContainerRestart(ctx context.Context, id string) error {
	return r.client.restartContainer(ctx, id, 10)
}

func (r *LocalRuntime) ContainerDelete(ctx context.Context, id string) error {
	if _, ok := logging.Lookup(ctx); ok {
		ctx = logging.With(ctx, logging.Context{Module: "agent"})
	} else {
		ctx = logging.With(ctx, logging.Context{StreamID: logging.NewStreamID(), Module: "agent"})
	}
	// 记录删除目标：先 inspect 拿到实际容器 ID 与归属（是否面板托管），
	// NotFound 视为已删除。删除是协调收敛的关键步骤，日志里必须能看到
	// "删的是哪个容器、结果如何"。
	if inspect, err := r.client.inspectContainer(ctx, id); err == nil {
		labels := inspect.Config.Labels
		logging.From(ctx).Debug("removing container",
			zap.String("container_name", id),
			zap.String("container_id", inspect.ID),
			zap.String("status", inspect.State.Status),
			zap.String("managed", labels["panel.application.managed"]),
			zap.String("application_id", labels["panel.application.id"]),
			zap.String("instance_id", labels["panel.application.instance.id"]),
			zap.String("generation", labels["panel.application.generation"]),
			zap.String("spec_hash", labels["panel.application.spec.hash"]))
	} else if !isDockerNotFound(err) {
		logging.From(ctx).Debug("container inspect before delete failed", zap.String("container_name", id), zap.Error(err))
	}
	err := r.client.removeContainer(ctx, id, true)
	if isDockerNotFound(err) {
		logging.From(ctx).Debug("container delete skipped: not found", zap.String("container_name", id))
		return nil
	}
	if err != nil {
		logging.From(ctx).Error("container delete failed", zap.String("container_name", id), zap.Error(err))
		return err
	}
	logging.From(ctx).Info("container deleted", zap.String("container_name", id))
	return nil
}

func (r *LocalRuntime) WriteManagedFiles(ctx context.Context, spec appruntime.Spec) error {
	if r == nil || r.client == nil {
		return errors.New("runtime is not configured")
	}
	_ = ctx
	return r.writeManagedFiles(spec)
}

func (r *LocalRuntime) Reload(ctx context.Context, req agentcontract.RuntimeReloadRequest) (agentcontract.RuntimeReloadResponse, error) {
	if r == nil || r.client == nil {
		return agentcontract.RuntimeReloadResponse{}, errors.New("runtime is not configured")
	}
	if len(req.ValidateCommand) == 0 || len(req.ReloadCommand) == 0 {
		return agentcontract.RuntimeReloadResponse{Phase: "unsupported", Error: "reload commands are required"}, nil
	}
	for _, file := range req.Spec.Files {
		if strings.TrimSpace(file.Kind) == appruntime.ManagedFileKindArchive {
			return agentcontract.RuntimeReloadResponse{Phase: "unsupported", Error: "managed archives require container recreation"}, nil
		}
	}
	containerName := firstNonEmpty(req.ContainerName, req.Spec.ContainerName, containerNameForInstance(req.Spec.InstanceID))
	inspect, err := r.client.inspectContainer(ctx, containerName)
	if err != nil {
		return agentcontract.RuntimeReloadResponse{}, err
	}
	if !inspect.State.Running {
		return agentcontract.RuntimeReloadResponse{Phase: "unsupported", Error: "container is not running"}, nil
	}
	if containerUsesLegacyInstanceWorkspace(inspect, req.Spec.ApplicationID, req.Spec.InstanceID) {
		return agentcontract.RuntimeReloadResponse{Phase: "unsupported", Error: "legacy application workspace requires container recreation"}, nil
	}
	snapshot, err := r.snapshotManagedFiles(req.Spec.ApplicationID, req.Spec.InstanceID)
	if err != nil {
		return agentcontract.RuntimeReloadResponse{}, err
	}
	if err := r.writeManagedFiles(req.Spec); err != nil {
		_ = r.restoreManagedFiles(req.Spec.ApplicationID, req.Spec.InstanceID, snapshot)
		return agentcontract.RuntimeReloadResponse{}, err
	}
	validation, err := r.client.execContainer(ctx, containerName, req.ValidateCommand)
	if err != nil {
		_ = r.restoreManagedFiles(req.Spec.ApplicationID, req.Spec.InstanceID, snapshot)
		return agentcontract.RuntimeReloadResponse{}, err
	}
	if validation.ExitCode != 0 {
		if restoreErr := r.restoreManagedFiles(req.Spec.ApplicationID, req.Spec.InstanceID, snapshot); restoreErr != nil {
			return agentcontract.RuntimeReloadResponse{}, fmt.Errorf("restore managed files after validation failure: %w", restoreErr)
		}
		return agentcontract.RuntimeReloadResponse{Phase: "validate", ExitCode: validation.ExitCode, Output: validation.Output, Error: "reload validation failed"}, nil
	}
	reloaded, err := r.client.execContainer(ctx, containerName, req.ReloadCommand)
	if err != nil {
		return agentcontract.RuntimeReloadResponse{}, err
	}
	if reloaded.ExitCode != 0 {
		return agentcontract.RuntimeReloadResponse{Phase: "reload", ExitCode: reloaded.ExitCode, Output: reloaded.Output, Error: "reload command failed"}, nil
	}
	current, err := r.client.inspectContainer(ctx, containerName)
	if err != nil {
		return agentcontract.RuntimeReloadResponse{}, err
	}
	if !current.State.Running || current.ID != inspect.ID {
		return agentcontract.RuntimeReloadResponse{Phase: "verify", Error: "container changed or stopped during reload"}, nil
	}
	if err := r.writeAppliedState(req.Spec, current.ID, "reload"); err != nil {
		return agentcontract.RuntimeReloadResponse{}, err
	}
	return agentcontract.RuntimeReloadResponse{Reloaded: true, Phase: "complete", ExitCode: 0, Output: reloaded.Output}, nil
}

func (r *LocalRuntime) CreateContainer(ctx context.Context, spec appruntime.Spec) (string, error) {
	if _, ok := logging.Lookup(ctx); ok {
		ctx = logging.With(ctx, logging.Context{Module: "agent"})
	} else {
		ctx = logging.With(ctx, logging.Context{StreamID: logging.NewStreamID(), Module: "agent"})
	}
	if r == nil || r.client == nil {
		return "", errors.New("runtime is not configured")
	}
	if strings.TrimSpace(spec.InstanceID) == "" {
		return "", errors.New("instance id is required")
	}
	if strings.TrimSpace(spec.ContainerName) == "" {
		return "", errors.New("container name is required")
	}
	if strings.TrimSpace(spec.Image) == "" {
		return "", errors.New("image is required")
	}
	if err := r.client.ensureManagedNetwork(ctx); err != nil {
		return "", err
	}
	if err := r.prepareNFSVolumes(ctx, spec); err != nil {
		return "", err
	}
	id, err := r.client.createContainer(ctx, spec)
	if err != nil && isDockerNameConflict(err) {
		// 同名容器冲突：只有确认占用者是同一应用/实例的托管容器，才允许
		// 删除后重试。非托管资源或归属不一致时必须把冲突交给 planner，不能
		// 让一次重试意外删除用户容器。
		occupantID := conflictingContainerID(err)
		inspectName := firstNonEmpty(occupantID, spec.ContainerName)
		occupant, inspectErr := r.client.inspectContainer(ctx, inspectName)
		if inspectErr != nil {
			return "", fmt.Errorf("inspect conflicting container %s: %w", inspectName, inspectErr)
		}
		if !managedContainerMatches(occupant, spec.ApplicationID, spec.InstanceID) {
			return "", fmt.Errorf("non-managed container conflict for %s", spec.ContainerName)
		}
		r.logContainerConflict(spec.ContainerName, err)
		if removeErr := r.client.removeContainer(ctx, firstNonEmpty(occupantID, spec.ContainerName), true); removeErr != nil && !isDockerNotFound(removeErr) {
			return "", fmt.Errorf("remove conflicting container %s before create: %w", spec.ContainerName, removeErr)
		}
		id, err = r.client.createContainer(ctx, spec)
	}
	if err != nil {
		return "", err
	}
	logging.From(ctx).Info("container created",
		zap.String("container_name", spec.ContainerName),
		zap.String("container_id", id),
		zap.String("instance_id", spec.InstanceID),
		zap.String("application_id", spec.ApplicationID),
		zap.Int("generation", spec.Generation),
		zap.String("spec_hash", spec.SpecHash))
	if err := r.writeAppliedState(spec, id, "recreate"); err != nil {
		_ = r.client.removeContainer(ctx, id, true)
		return "", err
	}
	return id, nil
}

// Reconcile converges one managed application instance to an immutable
// request. It is intentionally at-least-once safe: every step re-inspects
// the named resource and only removes containers carrying the panel managed
// identity for the same application and instance.
func (r *LocalRuntime) Reconcile(ctx context.Context, req agentcontract.RuntimeReconcileRequest) (response agentcontract.RuntimeReconcileResponse, runErr error) {
	recorder := &reconcileRecorder{ctx: ctx, executionID: req.ExecutionID}
	defer func() { response.Steps = append([]agentcontract.RuntimeReconcileStep(nil), recorder.steps...) }()
	// Probe observations decorate every response after the disposable-container
	// step ran, including failure responses: Panel needs the exact `nginx -t`
	// error text to explain why an image was rejected.
	var preflightOutput, imageVersion string
	preflightRequested := len(req.ImagePreflightCommand) > 0
	defer func() {
		if preflightRequested {
			response.PreflightOutput = preflightOutput
			response.ImageVersion = imageVersion
		}
	}()
	fail := func(code, class string, err error) (agentcontract.RuntimeReconcileResponse, error) {
		if errors.Is(err, errReconcileOwnership) {
			return agentcontract.RuntimeReconcileResponse{ErrorCode: "non_managed_conflict", ErrorClass: "non_managed_conflict", ErrorMessage: err.Error()}, nil
		}
		return agentcontract.RuntimeReconcileResponse{ErrorCode: code, ErrorClass: class, ErrorMessage: err.Error(), Retryable: true}, err
	}
	if r == nil || r.client == nil {
		return fail("docker_unavailable", "docker_unavailable", fmt.Errorf("runtime is not configured"))
	}
	if req.Action == "stop" || req.Action == "purge" {
		name := firstNonEmpty(req.PreviousContainerName, containerNameForInstance(req.InstanceID))
		err := recorder.do("inspect_container", func(stepctx context.Context) error {
			inspect, err := r.client.inspectContainer(stepctx, name)
			if isDockerNotFound(err) {
				return nil
			}
			if err != nil {
				return err
			}
			if !managedContainerMatches(inspect, req.ApplicationID, req.InstanceID) {
				return errReconcileOwnership
			}
			return nil
		})
		if err != nil {
			return fail("inspect_failed", "docker_unavailable", err)
		}
		var result agentcontract.RuntimeInstanceResponse
		err = recorder.do(req.Action, func(stepctx context.Context) error {
			var err error
			result, err = r.Stop(stepctx, agentcontract.RuntimeStopRequest{ApplicationID: req.ApplicationID, InstanceID: req.InstanceID, ContainerName: req.PreviousContainerName, Purge: req.Action == "purge", RemoveApplicationData: req.RemoveData})
			return err
		})
		if err != nil {
			return fail("stop_failed", "runtime", err)
		}
		state := appruntime.StatusStopped
		if req.Action == "purge" {
			state = appruntime.StatusMissing
		}
		return agentcontract.RuntimeReconcileResponse{ObservedState: state, ContainerName: result.ContainerName, ContainerID: result.ContainerID, ObservedAt: result.ObservedAt}, nil
	}
	if req.Action != "apply" {
		return agentcontract.RuntimeReconcileResponse{ErrorCode: "invalid_action", ErrorClass: "invalid_spec", ErrorMessage: "unsupported runtime action"}, nil
	}
	spec := req.Spec
	if strings.TrimSpace(spec.ApplicationID) == "" {
		spec.ApplicationID = req.ApplicationID
	}
	if strings.TrimSpace(spec.InstanceID) == "" {
		spec.InstanceID = req.InstanceID
	}
	if strings.TrimSpace(spec.ContainerName) == "" || strings.TrimSpace(spec.Image) == "" {
		return agentcontract.RuntimeReconcileResponse{ErrorCode: "invalid_spec", ErrorClass: "invalid_spec", ErrorMessage: "container name and image are required"}, nil
	}
	if spec.ApplicationID != req.ApplicationID || spec.InstanceID != req.InstanceID {
		return agentcontract.RuntimeReconcileResponse{ErrorCode: "invalid_spec_identity", ErrorClass: "invalid_spec", ErrorMessage: "runtime spec identity does not match request"}, nil
	}
	if err := recorder.do("write_files", func(stepctx context.Context) error { return r.WriteManagedFiles(stepctx, spec) }); err != nil {
		return fail("write_files_failed", "runtime", err)
	}
	var inspect dockerInspectResponse
	var inspectErr error
	err := recorder.do("inspect_container", func(stepctx context.Context) error {
		inspect, inspectErr = r.client.inspectContainer(stepctx, spec.ContainerName)
		if isDockerNotFound(inspectErr) {
			return nil
		}
		if inspectErr != nil {
			return inspectErr
		}
		if !managedContainerMatches(inspect, req.ApplicationID, req.InstanceID) {
			return errReconcileOwnership
		}
		return nil
	})
	if err != nil {
		return fail("inspect_failed", "docker_unavailable", err)
	}
	oldImageID := ""
	if inspectErr == nil {
		oldImageID = strings.TrimSpace(inspect.Image)
	}
	verify := func(containerID string, started bool) (agentcontract.RuntimeReconcileResponse, error) {
		var result agentcontract.RuntimeReconcileResponse
		var status appruntime.InstanceStatus
		err := recorder.do("verify_running", func(stepctx context.Context) error {
			var err error
			status, err = r.verifyContainerStartup(stepctx, req, spec, containerID, !started)
			if err != nil {
				result = reconcileStatusResponse(req, status, "")
				return err
			}
			// Report the digest of the image the container actually runs, not the
			// digest embedded in a reference (a tag reference carries none). The
			// lookup is best effort: an unreadable image must not fail an
			// otherwise healthy reconcile.
			result = reconcileStatusResponse(req, status, r.observedImageDigest(stepctx, spec.ContainerName))
			return nil
		})
		if err != nil {
			result.ErrorCode = "container_not_running"
			result.ErrorClass = "container_start_failed"
			result.ErrorMessage = containerNotRunningMessage(result, err)
			result.ErrorDetail = containerExitDiagnostic(result)
			// Keep the summary small; attach the run-scoped log only to detail.
			// Re-inspect by immutable ID when the last verify sample is still
			// non-terminal so a crash between polls still yields readable logs.
			result.ErrorDetail += r.attachStartupFailureEvidence(ctx, containerID, status, spec)
			result.Retryable = true
		}
		if err == nil {
			err = recorder.do("cleanup_legacy_workspace", func(stepctx context.Context) error {
				_ = stepctx
				return r.removeLegacyInstanceWorkspace(spec.ApplicationID, spec.InstanceID)
			})
		}
		if err == nil && started && oldImageID != "" {
			if newInspect, inspectNewErr := r.client.inspectContainer(ctx, containerID); inspectNewErr == nil {
				newImageID := strings.TrimSpace(newInspect.Image)
				if newImageID != "" && newImageID != oldImageID {
					_ = recorder.do("cleanup_old_image", func(stepctx context.Context) error {
						r.cleanupUnusedOldImage(stepctx, oldImageID)
						return nil
					})
				}
			}
		}
		return result, err
	}
	if inspectErr == nil {
		if managedContainerMatchesDesiredRuntime(inspect, req.DesiredSpecHash, req.DesiredGeneration, req.ApplicationID, req.InstanceID) {
			// A matching immutable spec does not imply that the desired running
			// state is satisfied. Containers whose process exited used to enter an
			// endless verify-only retry loop. Starting by name is idempotent and
			// preserves the exact container/configuration we already validated.
			if !inspect.State.Running {
				if err := recorder.do("start_container", func(stepctx context.Context) error {
					if err := r.applyPersistentMountOwnershipForImage(stepctx, spec, firstNonEmpty(inspect.Image, spec.Image)); err != nil {
						return &mountOwnershipError{err: err}
					}
					return r.client.startContainer(stepctx, spec.ContainerName)
				}); err != nil {
					var ownershipErr *mountOwnershipError
					if errors.As(err, &ownershipErr) {
						return fail("mount_ownership_failed", "runtime", ownershipErr.err)
					}
					result, runErr := fail("start_container_failed", "container_start_failed", err)
					result.ErrorDetail = strings.TrimPrefix(r.attachStartupFailureEvidence(ctx, inspect.ID, appruntime.InstanceStatus{
						ContainerID: inspect.ID,
						Status:      dockerStateToRuntime(inspect.State.Status, inspect.State.Running, inspect.State.ExitCode),
						StartedAt:   inspect.State.StartedAt,
						FinishedAt:  inspect.State.FinishedAt,
						ExitCode:    inspect.State.ExitCode,
						LastError:   inspect.State.Error,
					}, spec), "\n")
					return result, runErr
				}
			}
			return verify(inspect.ID, !inspect.State.Running)
		}
	}
	// Pull the desired image before touching an existing container. A failed pull
	// must leave the previous container running and serving traffic; only once the
	// new image is available locally may the replace path stop/remove it. First
	// installs (no container yet) naturally pull before create, and stop/purge
	// requests never reach this point.
	if err := recorder.do("ensure_image", func(stepctx context.Context) error {
		if err := r.client.pullImageWithOptions(stepctx, spec.Image, req.ImagePullOptions); err != nil {
			return err
		}
		// The image is available now; align implicit persistent mount
		// ownership before preflight so writability probes see the same
		// permissions as the serving container.
		if err := r.applyPersistentMountOwnership(stepctx, spec); err != nil {
			return &mountOwnershipError{err: err}
		}
		return nil
	}); err != nil {
		var ownershipErr *mountOwnershipError
		if errors.As(err, &ownershipErr) {
			return fail("mount_ownership_failed", "runtime", ownershipErr.err)
		}
		return fail("image_pull_failed", "registry_unavailable", err)
	}
	// Optional image preflight: validate the freshly pulled image against the
	// exact mounts/network it will receive, before the serving container is
	// stopped. A failure leaves the previous container untouched and retryable.
	if preflightRequested {
		preflightErr := recorder.do("image_preflight", func(stepctx context.Context) error {
			probe, err := r.runImageProbe(stepctx, spec, imageProbePurposePreflight, req.ImagePreflightCommand)
			// Keep the output even on failure so the response can explain it.
			preflightOutput = probe.Output
			if err != nil {
				return err
			}
			if probe.ExitCode != 0 {
				// The exit code alone cannot identify a bad config or image. Put
				// the first diagnostic line in the error summary so every caller
				// (not only the full ErrorDetail) can show the actual cause.
				if detail := firstProbeOutputLine(probe.Output); detail != "" {
					return fmt.Errorf("image preflight command exited with code %d: %s", probe.ExitCode, detail)
				}
				return fmt.Errorf("image preflight command exited with code %d", probe.ExitCode)
			}
			return nil
		})
		if preflightErr != nil {
			result, runErr := fail("image_preflight_failed", "image_preflight", preflightErr)
			result.ErrorDetail = boundedDiagnostic(preflightOutput)
			return result, runErr
		}
		if len(req.ImageVersionCommand) > 0 {
			// Version reporting feeds the Panel-side version-line check. It is an
			// observation, so a failed version command is recorded as a failed
			// step but must not block an image whose preflight already passed.
			_ = recorder.do("image_version", func(stepctx context.Context) error {
				probe, err := r.runImageProbe(stepctx, spec, imageProbePurposeVersion, req.ImageVersionCommand)
				imageVersion = probe.Output
				if err != nil {
					return err
				}
				if probe.ExitCode != 0 {
					return fmt.Errorf("image version command exited with code %d", probe.ExitCode)
				}
				return nil
			})
		}
	}
	if inspectErr == nil {
		if err := recorder.do("replace_stop", func(stepctx context.Context) error {
			err := r.client.stopContainer(stepctx, spec.ContainerName, 10)
			if isDockerNotFound(err) {
				return nil
			}
			return err
		}); err != nil {
			return fail("replace_stop_failed", "runtime", err)
		}
		if err := recorder.do("replace_remove", func(stepctx context.Context) error {
			err := r.client.removeContainer(stepctx, spec.ContainerName, true)
			if isDockerNotFound(err) {
				return nil
			}
			return err
		}); err != nil {
			return fail("replace_remove_failed", "runtime", err)
		}
	}
	var containerID string
	if err := recorder.do("create_container", func(stepctx context.Context) error {
		var err error
		containerID, err = r.CreateContainer(stepctx, spec)
		return err
	}); err != nil {
		result, runErr := fail("create_container_failed", "runtime", err)
		result.ErrorDetail = "containerLogs: unavailable (container never created)"
		return result, runErr
	}
	if err := recorder.do("start_container", func(stepctx context.Context) error { return r.client.startContainer(stepctx, containerID) }); err != nil {
		result, runErr := fail("start_container_failed", "container_start_failed", err)
		result.ErrorDetail = strings.TrimPrefix(r.attachStartupFailureEvidence(ctx, containerID, appruntime.InstanceStatus{ContainerID: containerID}, spec), "\n")
		return result, runErr
	}
	return verify(containerID, true)
}

// firstProbeOutputLine extracts the first non-empty line from a probe log for
// use in the short error summary. The complete output remains in ErrorDetail.
func firstProbeOutputLine(output string) string {
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		runes := []rune(line)
		if len(runes) > 512 {
			return string(runes[:512]) + "…"
		}
		return line
	}
	return ""
}

func reconcileStatusResponse(req agentcontract.RuntimeReconcileRequest, status appruntime.InstanceStatus, observedImageDigest string) agentcontract.RuntimeReconcileResponse {
	if status.ObservedAt.IsZero() {
		return agentcontract.RuntimeReconcileResponse{}
	}
	if strings.TrimSpace(observedImageDigest) == "" {
		observedImageDigest = imageDigestFromReference(status.Image)
	}
	return agentcontract.RuntimeReconcileResponse{
		ObservedState: status.Status, ContainerName: status.ContainerName, ContainerID: status.ContainerID,
		ObservedGeneration: req.DesiredGeneration, ObservedSpecHash: req.DesiredSpecHash,
		ObservedImageDigest: observedImageDigest, ObservedAt: status.ObservedAt,
		ErrorDetail: containerStatusDiagnostic(status),
	}
}

const maxContainerDiagnosticRunes = 4096

var containerDiagnosticCredential = regexp.MustCompile(`(?i)(password|passwd|passphrase|privatekey|token|authorization|secret)([=:][ \t]*)([^\s,;]+)`)
var containerDiagnosticBearer = regexp.MustCompile(`(?i)bearer\s+[^\s,;]+`)

func containerNotRunningMessage(result agentcontract.RuntimeReconcileResponse, fallback error) string {
	detail := strings.TrimSpace(result.ErrorDetail)
	if detail != "" {
		return boundedDiagnostic("container did not reach running state: " + detail)
	}
	return boundedDiagnostic(fallback.Error())
}

func containerExitDiagnostic(result agentcontract.RuntimeReconcileResponse) string {
	return boundedDiagnostic(strings.TrimSpace(result.ErrorDetail))
}

func containerStatusDiagnostic(status appruntime.InstanceStatus) string {
	if status.Status == appruntime.StatusRunning {
		return ""
	}
	parts := []string{fmt.Sprintf("status=%s", firstNonEmpty(status.Status, "unknown")), fmt.Sprintf("exitCode=%d", status.ExitCode)}
	if value := strings.TrimSpace(status.LastError); value != "" {
		parts = append(parts, "dockerError="+value)
	}
	if value := strings.TrimSpace(status.StartedAt); value != "" {
		parts = append(parts, "startedAt="+value)
	}
	if value := strings.TrimSpace(status.FinishedAt); value != "" {
		parts = append(parts, "finishedAt="+value)
	}
	return boundedDiagnostic(strings.Join(parts, "; "))
}

func boundedDiagnostic(value string) string {
	value = containerDiagnosticCredential.ReplaceAllString(value, "${1}${2}[REDACTED]")
	value = containerDiagnosticBearer.ReplaceAllString(value, "Bearer [REDACTED]")
	value = strings.Join(strings.Fields(value), " ")
	runes := []rune(value)
	if len(runes) <= maxContainerDiagnosticRunes {
		return value
	}
	return string(runes[:maxContainerDiagnosticRunes]) + "…"
}

func imageDigestFromReference(reference string) string {
	if index := strings.Index(reference, "@sha256:"); index >= 0 {
		return reference[index+1:]
	}
	return ""
}

// observedImageDigest resolves the digest of the image a running container uses.
// It inspects the container first because the runtime spec only carries a tag
// (for example "nginx:1.28-alpine"), then asks Docker for the image metadata and
// reports a registry RepoDigest. The caller treats an empty result as "unknown"
// rather than a failure: digest reporting is an observation, not a requirement.
func (r *LocalRuntime) observedImageDigest(ctx context.Context, containerName string) string {
	if r == nil || r.client == nil || strings.TrimSpace(containerName) == "" {
		return ""
	}
	inspect, err := r.client.inspectContainer(ctx, containerName)
	if err != nil {
		return ""
	}
	return r.imageDigestFromInspect(ctx, inspect)
}

// imageDigestFromInspect prefers an explicit digest reference and otherwise
// resolves the container's immutable image ID through the Docker image API.
func (r *LocalRuntime) imageDigestFromInspect(ctx context.Context, inspect dockerInspectResponse) string {
	if digest := imageDigestFromReference(inspect.Config.Image); digest != "" {
		return digest
	}
	imageID := strings.TrimSpace(inspect.Image)
	if imageID == "" || r == nil || r.client == nil {
		return ""
	}
	image, err := r.client.inspectImage(ctx, imageID)
	if err != nil {
		return ""
	}
	for _, repoDigest := range image.RepoDigests {
		if digest := imageDigestFromReference(repoDigest); digest != "" {
			return digest
		}
	}
	return ""
}

func managedContainerMatches(inspect dockerInspectResponse, applicationID, instanceID string) bool {
	labels := inspect.Config.Labels
	return labels["panel.application.managed"] == "true" &&
		labels["panel.application.id"] == applicationID &&
		labels["panel.application.instance.id"] == instanceID
}

func managedContainerMatchesDesiredRuntime(inspect dockerInspectResponse, specHash string, generation int, applicationID, instanceID string) bool {
	labels := inspect.Config.Labels
	return labels["panel.application.spec.hash"] == specHash &&
		labels["panel.application.generation"] == strconv.Itoa(generation) &&
		inspect.HostConfig.NetworkMode == managedBridgeNetwork &&
		!containerUsesLegacyInstanceWorkspace(inspect, applicationID, instanceID)
}

func containerUsesLegacyInstanceWorkspace(inspect dockerInspectResponse, applicationID, instanceID string) bool {
	legacyRoot := filepath.Clean(filepath.Join(defaultRuntimeRoot, applicationID, "instances", instanceID))
	for _, bind := range inspect.HostConfig.Binds {
		source := bind
		if index := strings.Index(source, ":"); index >= 0 {
			source = source[:index]
		}
		source = filepath.Clean(source)
		if source == legacyRoot || strings.HasPrefix(source, legacyRoot+string(os.PathSeparator)) {
			return true
		}
	}
	return false
}

// logContainerConflict 记录创建容器时的同名冲突详情：占用者是谁、是否面板
// 托管、属于哪个实例。占用者 ID 从 Docker 错误文本解析，随后 inspect 拿到
// 归属信息；inspect 失败只降级为记录错误文本，不阻断后续自愈。
func (r *LocalRuntime) logContainerConflict(containerName string, conflictErr error) {
	fields := []zap.Field{
		zap.String("container_name", containerName),
		zap.Error(conflictErr),
	}
	if occupantID := conflictingContainerID(conflictErr); occupantID != "" {
		fields = append(fields, zap.String("occupant_id", occupantID))
		if inspect, err := r.client.inspectContainer(context.Background(), occupantID); err == nil {
			labels := inspect.Config.Labels
			fields = append(fields,
				zap.String("occupant_name", inspect.Name),
				zap.String("occupant_status", inspect.State.Status),
				zap.String("occupant_image", inspect.Config.Image),
				zap.String("occupant_created_at", inspect.Created),
				zap.String("occupant_managed", labels["panel.application.managed"]),
				zap.String("occupant_application_id", labels["panel.application.id"]),
				zap.String("occupant_instance_id", labels["panel.application.instance.id"]),
				zap.String("occupant_generation", labels["panel.application.generation"]),
				zap.String("occupant_spec_hash", labels["panel.application.spec.hash"]))
		}
	}
	logging.From(logging.Background("agent")).Warn("container name conflict; removing occupant before retry", fields...)
}

// conflictingContainerID 从 Docker 的 create 冲突错误文本中提取占用容器的
// ID，形如 "... is already in use by container \"<id>\" ..."。
func conflictingContainerID(err error) string {
	if err == nil {
		return ""
	}
	matches := conflictOccupantIDPattern.FindStringSubmatch(err.Error())
	if len(matches) != 2 {
		return ""
	}
	return strings.TrimSpace(matches[1])
}

func (r *LocalRuntime) Images(ctx context.Context) ([]agentcontract.DockerImage, error) {
	return r.client.listImages(ctx)
}

func (r *LocalRuntime) PullImage(ctx context.Context, reference string) error {
	return r.PullImageWithOptions(ctx, reference, nil)
}

func (r *LocalRuntime) PullImageWithOptions(ctx context.Context, reference string, opts *agentcontract.ImagePullOptions) error {
	trimmedRef := strings.TrimSpace(reference)
	inspectRef := trimmedRef
	if fromImage, tag := dockerPullImageParts(trimmedRef); tag != "" {
		inspectRef = fromImage + ":" + tag
	}
	oldImageID := ""
	if r != nil && r.client != nil && inspectRef != "" {
		if oldImg, err := r.client.inspectImage(ctx, inspectRef); err == nil {
			oldImageID = strings.TrimSpace(oldImg.ID)
		}
	}
	if err := r.client.pullImageWithOptions(ctx, reference, opts); err != nil {
		return err
	}
	if oldImageID != "" && r != nil && r.client != nil && inspectRef != "" {
		if newImg, err := r.client.inspectImage(ctx, inspectRef); err == nil {
			newImageID := strings.TrimSpace(newImg.ID)
			if newImageID != "" && newImageID != oldImageID {
				r.cleanupUnusedOldImage(ctx, oldImageID)
			}
		}
	}
	return nil
}

// cleanupUnusedOldImage best-effort removes an old image ID when no live
// container still references it. Errors are logged and swallowed so an
// already-succeeded reconcile or pull is never turned into a failure.
func (r *LocalRuntime) cleanupUnusedOldImage(ctx context.Context, oldImageID string) {
	oldImageID = strings.TrimSpace(oldImageID)
	if oldImageID == "" || r == nil || r.client == nil {
		return
	}
	containers, err := r.client.listContainers(ctx)
	if err != nil {
		logging.From(ctx).Warn("skip old image cleanup: failed to list containers",
			zap.String("image_id", oldImageID), zap.Error(err))
		return
	}
	for _, container := range containers {
		if strings.TrimSpace(container.ImageID) == oldImageID {
			return
		}
	}
	if err := r.client.removeImage(ctx, oldImageID); err != nil {
		logging.From(ctx).Warn("best-effort old image cleanup failed",
			zap.String("image_id", oldImageID), zap.Error(err))
	}
}

func (r *LocalRuntime) DeleteImage(ctx context.Context, id string) error {
	return r.client.removeImage(ctx, id)
}

func (r *LocalRuntime) Networks(ctx context.Context) ([]agentcontract.DockerNetwork, error) {
	return r.client.listNetworks(ctx)
}

func (r *LocalRuntime) Volumes(ctx context.Context) ([]agentcontract.DockerVolume, error) {
	return r.client.listVolumes(ctx)
}

func (r *LocalRuntime) DeleteVolume(ctx context.Context, name string) error {
	return r.client.removeVolume(ctx, name)
}

func (r *LocalRuntime) writeManagedFiles(spec appruntime.Spec) error {
	if err := r.migrateLegacyInstanceWorkspace(spec.ApplicationID, spec.InstanceID); err != nil {
		return err
	}
	previous, err := r.readManagedFilesManifest(spec.ApplicationID, spec.InstanceID)
	if err != nil {
		return err
	}
	manifest := managedFilesManifest{Entries: []managedFileManifestEntry{}}
	// Fingerprints are an optimization cache; stale entries self-heal on the
	// next drift check, so invalidation failures must not fail the deploy.
	_ = r.invalidateFingerprints(spec.ApplicationID, spec.InstanceID)
	for _, file := range spec.Files {
		if strings.TrimSpace(file.Kind) == appruntime.ManagedFileKindArchive {
			entry, err := r.writeManagedArchive(spec, file)
			if err != nil {
				return err
			}
			manifest.Entries = append(manifest.Entries, entry)
			continue
		}
		target, err := safeRuntimePath(r.root, spec.ApplicationID, spec.InstanceID, "files", file.Path)
		if err != nil {
			return err
		}
		if err := ensureManagedDirectory(filepath.Dir(target)); err != nil {
			return err
		}
		mode, err := managedFileMode(file.Mode)
		if err != nil {
			return err
		}
		if err := writeFileAtomic(target, file.Content, mode); err != nil {
			return err
		}
		if err := os.Chmod(target, mode); err != nil {
			return err
		}
		if err := applyOwnership(target, file.UID, file.GID); err != nil {
			return err
		}
		manifest.Entries = append(manifest.Entries, managedFileManifestEntry{
			Kind:   appruntime.ManagedFileKindFile,
			Path:   path.Clean(strings.TrimPrefix(file.Path, "/")),
			SHA256: sha256Hex(file.Content),
			Mode:   formatFileMode(mode),
			UID:    cloneInt(file.UID),
			GID:    cloneInt(file.GID),
		})
	}
	if err := r.removeStaleManagedFiles(spec.ApplicationID, spec.InstanceID, previous, manifest); err != nil {
		return err
	}
	if err := r.writeManagedFilesManifest(spec.ApplicationID, spec.InstanceID, manifest); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(r.root, spec.ApplicationID, "persistent"), 0o700); err != nil {
		return err
	}
	return r.preparePersistentMounts(spec)
}

func writeFileAtomic(target string, content []byte, mode os.FileMode) error {
	if err := ensureManagedDirectory(filepath.Dir(target)); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), ".panel-write-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if goruntime.GOOS == "windows" {
		_ = os.Remove(target)
	}
	return os.Rename(tmpName, target)
}

// ensureManagedDirectory creates a managed-file parent directory and keeps it
// traversable by non-root container users such as the nginx worker.
func ensureManagedDirectory(dir string) error {
	if err := os.MkdirAll(dir, managedDirectoryMode); err != nil {
		return err
	}
	return os.Chmod(dir, managedDirectoryMode)
}

func (r *LocalRuntime) writeManagedArchive(spec appruntime.Spec, file appruntime.ManagedFile) (managedFileManifestEntry, error) {
	targetDir, err := safeRuntimePath(r.root, spec.ApplicationID, spec.InstanceID, "files", file.Path)
	if err != nil {
		return managedFileManifestEntry{}, err
	}
	archivePath, err := safeRuntimePath(r.root, spec.ApplicationID, spec.InstanceID, "archives", file.Path+".archive")
	if err != nil {
		return managedFileManifestEntry{}, err
	}
	expected := sha256Hex(file.Content)
	if err := os.MkdirAll(filepath.Dir(archivePath), 0o700); err != nil {
		return managedFileManifestEntry{}, err
	}
	if err := os.WriteFile(archivePath, file.Content, 0o600); err != nil {
		return managedFileManifestEntry{}, err
	}
	if err := os.Chmod(archivePath, 0o600); err != nil {
		return managedFileManifestEntry{}, err
	}
	current, err := fileSHA256Hex(archivePath)
	if err != nil {
		return managedFileManifestEntry{}, err
	}
	if current != expected {
		return managedFileManifestEntry{}, fmt.Errorf("managed archive sha256 mismatch for %s", file.Path)
	}
	if err := os.RemoveAll(targetDir); err != nil {
		return managedFileManifestEntry{}, err
	}
	if err := os.MkdirAll(targetDir, 0o700); err != nil {
		return managedFileManifestEntry{}, err
	}
	entries, err := extractManagedArchive(file.Content, targetDir, managedArchiveOwner{UID: file.UID, GID: file.GID})
	if err != nil {
		return managedFileManifestEntry{}, err
	}
	return managedFileManifestEntry{
		Kind:     appruntime.ManagedFileKindArchive,
		Path:     path.Clean(strings.TrimPrefix(file.Path, "/")),
		SHA256:   expected,
		TreeHash: managedArchiveTreeHash(entries),
		UID:      cloneInt(file.UID),
		GID:      cloneInt(file.GID),
	}, nil
}

func (r *LocalRuntime) preparePersistentMounts(spec appruntime.Spec) error {
	for _, mount := range spec.Mounts {
		if mount.Type != "persistent" {
			continue
		}
		source, err := safePersistentMountDir(r.root, spec.ApplicationID, mount.Source)
		if err != nil {
			return err
		}
		mode := os.FileMode(0o700)
		if strings.TrimSpace(mount.Mode) != "" {
			parsed, err := strconv.ParseUint(strings.TrimSpace(mount.Mode), 8, 32)
			if err != nil {
				return fmt.Errorf("persistent mount mode is invalid: %w", err)
			}
			mode = os.FileMode(parsed)
		}
		if err := os.MkdirAll(source, mode); err != nil {
			return err
		}
		if strings.TrimSpace(mount.Mode) != "" {
			if err := os.Chmod(source, mode); err != nil {
				return err
			}
		}
		if err := applyOwnership(source, mount.UID, mount.GID); err != nil {
			return err
		}
	}
	return nil
}

func (r *LocalRuntime) prepareNFSVolumes(ctx context.Context, spec appruntime.Spec) error {
	for _, mount := range spec.Mounts {
		if strings.TrimSpace(mount.Type) != "nfs" {
			continue
		}
		name := nfsVolumeName(mount.Source, mount.Target)
		volumes, err := r.client.listVolumes(ctx)
		if err != nil {
			return err
		}
		for _, volume := range volumes {
			if volume.Name != name {
				continue
			}
			// 同名卷必须是我们创建的 NFS 卷且属于当前应用，否则报错避免挂错卷。
			if volume.Driver != "local" || volume.Labels[labelStorageNFS] != "true" || volume.Labels[labelStorageApplication] != spec.ApplicationID {
				return fmt.Errorf("nfs volume %s exists but does not match the expected storage configuration", name)
			}
			break
		}
		opts, err := nfsVolumeOptions(mount.Source, mount.ReadOnly)
		if err != nil {
			return err
		}
		if err := ensureNFSClient(ctx); err != nil {
			return fmt.Errorf("prepare nfs volume: %w", err)
		}
		labels := map[string]string{labelStorageNFS: "true", labelStorageApplication: spec.ApplicationID}
		if err := r.client.createVolume(ctx, name, opts, labels); err != nil {
			return fmt.Errorf("create nfs volume: %w", err)
		}
	}
	return nil
}

func (r *LocalRuntime) cleanupNFSVolumes(ctx context.Context, applicationID string) error {
	volumes, err := r.client.listVolumes(ctx)
	if err != nil {
		return err
	}
	for _, volume := range volumes {
		if volume.Labels[labelStorageNFS] != "true" || volume.Labels[labelStorageApplication] != applicationID || volume.ContainerCount > 0 {
			continue
		}
		_ = r.client.removeVolume(ctx, volume.Name)
	}
	return nil
}

func nfsVolumeName(source, target string) string {
	return nfsvol.Name(source, target)
}

func nfsVolumeOptions(source string, readOnly bool) (map[string]string, error) {
	return nfsvol.Options(source, readOnly)
}

func splitNFSSource(source string) (string, string, error) {
	return nfsvol.SplitSource(source)
}

func ensureNFSClient(ctx context.Context) error {
	if _, err := exec.LookPath("mount.nfs"); err == nil {
		return nil
	}
	if _, err := exec.LookPath("mount.nfs4"); err == nil {
		return nil
	}
	if goruntime.GOOS != "linux" {
		return errors.New("nfs client (nfs-common) is required on the host")
	}
	cmd := exec.CommandContext(ctx, "apt-get", "install", "-y", "--no-install-recommends", "nfs-common")
	cmd.Env = append(cmd.Environ(), "DEBIAN_FRONTEND=noninteractive")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("install nfs-common failed: %v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
func managedFileMode(value string) (os.FileMode, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0o600, nil
	}
	parsed, err := strconv.ParseUint(value, 8, 32)
	if err != nil {
		return 0, fmt.Errorf("managed file mode is invalid: %w", err)
	}
	return os.FileMode(parsed), nil
}

func applyOwnership(path string, uidValue, gidValue *int) error {
	if uidValue == nil && gidValue == nil {
		return nil
	}
	uid := -1
	gid := -1
	if uidValue != nil {
		uid = *uidValue
	}
	if gidValue != nil {
		gid = *gidValue
	}
	return os.Chown(path, uid, gid)
}

type managedFilesManifest struct {
	Entries []managedFileManifestEntry `json:"entries"`
}

const managedFingerprintsPath = "managed-files.fingerprint.json"

// managedFileFingerprint is a cheap stat-based fingerprint used to skip
// expensive SHA-256 drift checks when file metadata is unchanged.
type managedFileFingerprint struct {
	Size          int64 `json:"size"`
	MTimeUnixNano int64 `json:"mtimeUnixNano"`
	Dir           bool  `json:"dir,omitempty"`
}

type managedFilesFingerprints struct {
	Files map[string]managedFileFingerprint            `json:"files"`
	Trees map[string]map[string]managedFileFingerprint `json:"trees,omitempty"`
}

func (r *LocalRuntime) fingerprintsPath(appID, instanceID string) (string, error) {
	return safeRuntimePath(r.root, appID, instanceID, "state", managedFingerprintsPath)
}

func (r *LocalRuntime) readFingerprints(appID, instanceID string) managedFilesFingerprints {
	cache := managedFilesFingerprints{Files: map[string]managedFileFingerprint{}}
	target, err := r.fingerprintsPath(appID, instanceID)
	if err != nil {
		return cache
	}
	raw, err := os.ReadFile(target)
	if err != nil {
		return cache
	}
	_ = json.Unmarshal(raw, &cache)
	if cache.Files == nil {
		cache.Files = map[string]managedFileFingerprint{}
	}
	return cache
}

func (r *LocalRuntime) writeFingerprints(appID, instanceID string, cache managedFilesFingerprints) error {
	target, err := r.fingerprintsPath(appID, instanceID)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(cache)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	if err := writeFileAtomic(target, raw, 0o600); err != nil {
		return err
	}
	return os.Chmod(target, 0o600)
}

func (r *LocalRuntime) invalidateFingerprints(appID, instanceID string) error {
	target, err := r.fingerprintsPath(appID, instanceID)
	if err != nil {
		return err
	}
	if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func fingerprintOf(info os.FileInfo) managedFileFingerprint {
	return managedFileFingerprint{
		Size:          info.Size(),
		MTimeUnixNano: info.ModTime().UnixNano(),
		Dir:           info.IsDir(),
	}
}

func fingerprintEqual(a, b managedFileFingerprint) bool {
	return a.Size == b.Size && a.MTimeUnixNano == b.MTimeUnixNano && a.Dir == b.Dir
}

type managedFileManifestEntry struct {
	Kind     string `json:"kind"`
	Path     string `json:"path"`
	SHA256   string `json:"sha256"`
	Mode     string `json:"mode,omitempty"`
	TreeHash string `json:"treeHash,omitempty"`
	UID      *int   `json:"uid,omitempty"`
	GID      *int   `json:"gid,omitempty"`
}

type managedFilesSnapshot struct {
	Manifest managedFilesManifest
	Files    map[string][]byte
}

func (r *LocalRuntime) readManagedFilesManifest(appID, instanceID string) (managedFilesManifest, error) {
	target, err := safeRuntimePath(r.root, appID, instanceID, "manifest", managedFilesManifestPath)
	if err != nil {
		return managedFilesManifest{}, err
	}
	raw, err := os.ReadFile(target)
	if errors.Is(err, os.ErrNotExist) {
		return managedFilesManifest{Entries: []managedFileManifestEntry{}}, nil
	}
	if err != nil {
		return managedFilesManifest{}, err
	}
	var manifest managedFilesManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return managedFilesManifest{}, err
	}
	if manifest.Entries == nil {
		manifest.Entries = []managedFileManifestEntry{}
	}
	return manifest, nil
}

func (r *LocalRuntime) removeStaleManagedFiles(appID, instanceID string, previous, next managedFilesManifest) error {
	wanted := map[string]struct{}{}
	for _, entry := range next.Entries {
		wanted[entry.Kind+"\x00"+entry.Path] = struct{}{}
	}
	for _, entry := range previous.Entries {
		if _, ok := wanted[entry.Kind+"\x00"+entry.Path]; ok {
			continue
		}
		if strings.TrimSpace(entry.Kind) == appruntime.ManagedFileKindArchive {
			targetDir, err := safeRuntimePath(r.root, appID, instanceID, "files", entry.Path)
			if err != nil {
				return err
			}
			archivePath, err := safeRuntimePath(r.root, appID, instanceID, "archives", entry.Path+".archive")
			if err != nil {
				return err
			}
			if err := os.RemoveAll(targetDir); err != nil {
				return err
			}
			if err := os.Remove(archivePath); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			continue
		}
		target, err := safeRuntimePath(r.root, appID, instanceID, "files", entry.Path)
		if err != nil {
			return err
		}
		if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		removeEmptyParents(filepath.Dir(target), filepath.Join(r.root, appID, "files"))
	}
	return nil
}

func removeEmptyParents(dir, stop string) {
	stop = filepath.Clean(stop)
	for current := filepath.Clean(dir); current != stop && strings.HasPrefix(current, stop+string(os.PathSeparator)); current = filepath.Dir(current) {
		if err := os.Remove(current); err != nil {
			return
		}
	}
}

func (r *LocalRuntime) snapshotManagedFiles(appID, instanceID string) (managedFilesSnapshot, error) {
	manifest, err := r.readManagedFilesManifest(appID, instanceID)
	if err != nil {
		return managedFilesSnapshot{}, err
	}
	snapshot := managedFilesSnapshot{Manifest: manifest, Files: map[string][]byte{}}
	for _, entry := range manifest.Entries {
		if strings.TrimSpace(entry.Kind) == appruntime.ManagedFileKindArchive {
			return managedFilesSnapshot{}, errors.New("managed archives cannot be snapshotted for reload")
		}
		target, err := safeRuntimePath(r.root, appID, instanceID, "files", entry.Path)
		if err != nil {
			return managedFilesSnapshot{}, err
		}
		content, err := os.ReadFile(target)
		if err != nil {
			return managedFilesSnapshot{}, err
		}
		snapshot.Files[entry.Path] = content
	}
	return snapshot, nil
}

func (r *LocalRuntime) restoreManagedFiles(appID, instanceID string, snapshot managedFilesSnapshot) error {
	current, err := r.readManagedFilesManifest(appID, instanceID)
	if err != nil {
		return err
	}
	if err := r.removeStaleManagedFiles(appID, instanceID, current, snapshot.Manifest); err != nil {
		return err
	}
	for _, entry := range snapshot.Manifest.Entries {
		content, ok := snapshot.Files[entry.Path]
		if !ok {
			return fmt.Errorf("managed file snapshot is missing %s", entry.Path)
		}
		target, err := safeRuntimePath(r.root, appID, instanceID, "files", entry.Path)
		if err != nil {
			return err
		}
		mode, err := managedFileMode(entry.Mode)
		if err != nil {
			return err
		}
		if err := writeFileAtomic(target, content, mode); err != nil {
			return err
		}
		if err := applyOwnership(target, entry.UID, entry.GID); err != nil {
			return err
		}
	}
	return r.writeManagedFilesManifest(appID, instanceID, snapshot.Manifest)
}

func (r *LocalRuntime) writeManagedFilesManifest(appID, instanceID string, manifest managedFilesManifest) error {
	sort.Slice(manifest.Entries, func(i, j int) bool { return manifest.Entries[i].Path < manifest.Entries[j].Path })
	raw, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	target, err := safeRuntimePath(r.root, appID, instanceID, "manifest", managedFilesManifestPath)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	if err := writeFileAtomic(target, raw, 0o600); err != nil {
		return err
	}
	return os.Chmod(target, 0o600)
}

type appliedState struct {
	ContainerID   string `json:"containerId"`
	ContainerName string `json:"containerName"`
	Generation    int    `json:"generation"`
	SpecHash      string `json:"specHash"`
	ApplyMode     string `json:"applyMode"`
	AppliedAt     string `json:"appliedAt"`
}

func (s appliedState) matches(container agentcontract.DockerContainer) bool {
	if strings.TrimSpace(s.ContainerID) != "" && s.ContainerID != container.ID {
		return false
	}
	if strings.TrimSpace(s.ContainerName) == "" {
		return true
	}
	for _, name := range container.Names {
		if strings.TrimPrefix(name, "/") == s.ContainerName {
			return true
		}
	}
	return false
}

func (r *LocalRuntime) writeAppliedState(spec appruntime.Spec, containerID, applyMode string) error {
	state := appliedState{
		ContainerID: containerID, ContainerName: spec.ContainerName, Generation: spec.Generation,
		SpecHash: spec.SpecHash, ApplyMode: applyMode, AppliedAt: time.Now().UTC().Format(time.RFC3339Nano),
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	target, err := safeRuntimePath(r.root, spec.ApplicationID, spec.InstanceID, "state", appliedStatePath)
	if err != nil {
		return err
	}
	return writeFileAtomic(target, raw, 0o600)
}

func (r *LocalRuntime) readAppliedState(appID, instanceID string) (appliedState, error) {
	target, err := safeRuntimePath(r.root, appID, instanceID, "state", appliedStatePath)
	if err != nil {
		return appliedState{}, err
	}
	raw, err := os.ReadFile(target)
	if err != nil {
		return appliedState{}, err
	}
	var state appliedState
	if err := json.Unmarshal(raw, &state); err != nil {
		return appliedState{}, err
	}
	return state, nil
}

func (r *LocalRuntime) managedFilesDrift(appID, instanceID string) (string, bool, error) {
	target, err := safeRuntimePath(r.root, appID, instanceID, "manifest", managedFilesManifestPath)
	if err != nil {
		return "", false, err
	}
	raw, err := os.ReadFile(target)
	if errors.Is(err, os.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", true, err
	}
	var manifest managedFilesManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return sha256Hex(raw), true, err
	}
	cache := r.readFingerprints(appID, instanceID)
	cacheDirty := false
	for i := range manifest.Entries {
		entry := &manifest.Entries[i]
		updated, drifted, err := r.managedFileEntryDrift(appID, instanceID, entry, &cache)
		if err != nil || drifted {
			return sha256Hex(raw), true, err
		}
		cacheDirty = cacheDirty || updated
	}
	if cacheDirty {
		// The fingerprint cache is an optimization; a write failure only means
		// the next drift check falls back to full hashing.
		_ = r.writeFingerprints(appID, instanceID, cache)
	}
	return sha256Hex(raw), false, nil
}

func (r *LocalRuntime) managedFileEntryDrift(appID, instanceID string, entry *managedFileManifestEntry, cache *managedFilesFingerprints) (bool, bool, error) {
	switch strings.TrimSpace(entry.Kind) {
	case appruntime.ManagedFileKindArchive:
		archiveKey := "archives/" + strings.TrimPrefix(entry.Path, "/") + ".archive"
		archivePath, err := safeRuntimePath(r.root, appID, instanceID, "archives", entry.Path+".archive")
		if err != nil {
			return false, true, err
		}
		archiveInfo, err := os.Stat(archivePath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return false, true, nil
			}
			return false, true, err
		}
		archiveFP := fingerprintOf(archiveInfo)
		targetDir, err := safeRuntimePath(r.root, appID, instanceID, "files", entry.Path)
		if err != nil {
			return false, true, err
		}
		treeFPs, err := snapshotTreeFingerprints(targetDir)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return false, true, nil
			}
			return false, true, err
		}
		if fingerprintEqual(cache.Files[archiveKey], archiveFP) && fingerprintTreeEqual(cache.Trees[archiveKey], treeFPs) {
			return false, false, nil
		}
		treeHash, err := directoryTreeHash(targetDir)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return false, true, nil
			}
			return false, true, err
		}
		if treeHash != entry.TreeHash {
			return false, true, nil
		}
		if cache.Trees == nil {
			cache.Trees = map[string]map[string]managedFileFingerprint{}
		}
		cache.Files[archiveKey] = archiveFP
		cache.Trees[archiveKey] = treeFPs
		return true, false, nil
	default:
		key := "files/" + strings.TrimPrefix(entry.Path, "/")
		target, err := safeRuntimePath(r.root, appID, instanceID, "files", entry.Path)
		if err != nil {
			return false, true, err
		}
		info, err := os.Stat(target)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return false, true, nil
			}
			return false, true, err
		}
		fp := fingerprintOf(info)
		updated := false
		if !fingerprintEqual(cache.Files[key], fp) {
			got, err := fileSHA256Hex(target)
			if err != nil {
				if errors.Is(err, os.ErrNotExist) {
					return false, true, nil
				}
				return false, true, err
			}
			if got != entry.SHA256 {
				return false, true, nil
			}
			cache.Files[key] = fp
			updated = true
		}
		if entry.Mode != "" && formatFileMode(info.Mode()) != entry.Mode {
			return false, true, nil
		}
		ownerMatches, err := fileOwnerMatches(info, entry.UID, entry.GID)
		if err != nil {
			return false, true, err
		}
		if !ownerMatches {
			return false, true, nil
		}
		return updated, false, nil
	}
}

func snapshotTreeFingerprints(root string) (map[string]managedFileFingerprint, error) {
	out := map[string]managedFileFingerprint{}
	err := filepath.WalkDir(root, func(filePath string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if filePath == root {
			return nil
		}
		rel, err := filepath.Rel(root, filePath)
		if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		out[filepath.ToSlash(rel)] = fingerprintOf(info)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func fingerprintTreeEqual(a, b map[string]managedFileFingerprint) bool {
	if len(a) != len(b) {
		return false
	}
	for key, fp := range a {
		other, ok := b[key]
		if !ok || !fingerprintEqual(fp, other) {
			return false
		}
	}
	return true
}

type managedArchiveEntry struct {
	Name   string
	Dir    bool
	Mode   os.FileMode
	SHA256 string
}

type managedArchiveOwner struct {
	UID *int
	GID *int
}

// extractManagedArchive validates and extracts an archive into targetDir in a
// single pass, writing each file directly to disk while computing its SHA-256.
// Only entry metadata is kept in memory, so peak memory stays close to the size
// of the compressed archive itself.
func extractManagedArchive(content []byte, targetDir string, owner managedArchiveOwner) ([]managedArchiveEntry, error) {
	if len(content) == 0 {
		return nil, errors.New("managed archive content is required")
	}
	if looksLikeZip(content) {
		reader, err := zip.NewReader(bytes.NewReader(content), int64(len(content)))
		if err != nil {
			return nil, fmt.Errorf("managed archive zip is invalid: %w", err)
		}
		return extractManagedZip(reader, targetDir, int64(len(content)), owner)
	}
	if gzipReader, err := gzip.NewReader(bytes.NewReader(content)); err == nil {
		defer gzipReader.Close()
		return extractManagedTar(tar.NewReader(gzipReader), targetDir, int64(len(content)), owner)
	}
	if entries, err := extractManagedTar(tar.NewReader(bytes.NewReader(content)), targetDir, int64(len(content)), owner); err == nil {
		return entries, nil
	}
	return nil, errors.New("managed archive must be zip, tar, tar.gz, or tgz")
}

func extractManagedZip(reader *zip.Reader, targetDir string, compressedSize int64, owner managedArchiveOwner) ([]managedArchiveEntry, error) {
	out := []managedArchiveEntry{}
	entries := 0
	var extracted int64
	for _, file := range reader.File {
		name, ok := cleanManagedArchiveEntryName(file.Name)
		if !ok {
			return nil, errors.New("managed archive path must stay inside the archive root")
		}
		if name == "" {
			continue
		}
		entries++
		if entries > managedArchiveMaxFiles {
			return nil, managedArchiveLimitError()
		}
		info := file.FileInfo()
		if info.IsDir() {
			if err := validateManagedArchiveLimits(name, entries, extracted, compressedSize); err != nil {
				return nil, err
			}
			if err := makeManagedArchiveDir(targetDir, name, archiveEntryMode(info.Mode(), true), owner); err != nil {
				return nil, err
			}
			out = append(out, managedArchiveEntry{Name: name, Dir: true, Mode: archiveEntryMode(info.Mode(), true)})
			continue
		}
		if file.UncompressedSize64 > uint64(managedArchiveMaxExtracted) {
			return nil, managedArchiveLimitError()
		}
		remaining := managedArchiveMaxExtracted - extracted
		if remaining < 0 {
			return nil, managedArchiveLimitError()
		}
		rc, err := file.Open()
		if err != nil {
			return nil, err
		}
		entry, written, writeErr := writeManagedArchiveEntry(targetDir, name, archiveEntryMode(info.Mode(), false), rc, remaining, owner)
		closeErr := rc.Close()
		if writeErr != nil {
			return nil, writeErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
		extracted += written
		if err := validateManagedArchiveLimits(name, entries, extracted, compressedSize); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return nonEmptyManagedArchive(out)
}

func extractManagedTar(reader *tar.Reader, targetDir string, compressedSize int64, owner managedArchiveOwner) ([]managedArchiveEntry, error) {
	out := []managedArchiveEntry{}
	entries := 0
	var extracted int64
	for {
		header, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("managed archive tar is invalid: %w", err)
		}
		name, ok := cleanManagedArchiveEntryName(header.Name)
		if !ok {
			return nil, errors.New("managed archive path must stay inside the archive root")
		}
		if name == "" {
			continue
		}
		entries++
		if entries > managedArchiveMaxFiles {
			return nil, managedArchiveLimitError()
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if err := validateManagedArchiveLimits(name, entries, extracted, compressedSize); err != nil {
				return nil, err
			}
			if err := makeManagedArchiveDir(targetDir, name, archiveEntryMode(header.FileInfo().Mode(), true), owner); err != nil {
				return nil, err
			}
			out = append(out, managedArchiveEntry{Name: name, Dir: true, Mode: archiveEntryMode(header.FileInfo().Mode(), true)})
		case tar.TypeReg, tar.TypeRegA:
			if header.Size < 0 || header.Size > managedArchiveMaxExtracted-extracted {
				return nil, managedArchiveLimitError()
			}
			remaining := managedArchiveMaxExtracted - extracted
			entry, written, err := writeManagedArchiveEntry(targetDir, name, archiveEntryMode(header.FileInfo().Mode(), false), reader, remaining, owner)
			if err != nil {
				return nil, err
			}
			extracted += written
			if err := validateManagedArchiveLimits(name, entries, extracted, compressedSize); err != nil {
				return nil, err
			}
			out = append(out, entry)
		default:
			continue
		}
	}
	return nonEmptyManagedArchive(out)
}

func makeManagedArchiveDir(targetDir, name string, mode os.FileMode, owner managedArchiveOwner) error {
	dir := filepath.Join(targetDir, filepath.FromSlash(name))
	if err := os.MkdirAll(dir, mode); err != nil {
		return err
	}
	if err := os.Chmod(dir, mode); err != nil {
		return err
	}
	return applyOwnership(dir, owner.UID, owner.GID)
}

func writeManagedArchiveEntry(targetDir, name string, mode os.FileMode, content io.Reader, maxBytes int64, owner managedArchiveOwner) (managedArchiveEntry, int64, error) {
	target, err := safeArchiveTarget(targetDir, name)
	if err != nil {
		return managedArchiveEntry{}, 0, err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return managedArchiveEntry{}, 0, err
	}
	file, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return managedArchiveEntry{}, 0, err
	}
	hasher := sha256.New()
	written, err := io.Copy(io.MultiWriter(file, hasher), io.LimitReader(content, maxBytes+1))
	if err != nil {
		_ = file.Close()
		_ = os.Remove(target)
		return managedArchiveEntry{}, 0, err
	}
	if written > maxBytes {
		_ = file.Close()
		_ = os.Remove(target)
		return managedArchiveEntry{}, 0, managedArchiveLimitError()
	}
	if err := file.Chmod(mode); err != nil {
		_ = file.Close()
		return managedArchiveEntry{}, 0, err
	}
	if err := file.Close(); err != nil {
		return managedArchiveEntry{}, 0, err
	}
	if err := applyOwnership(target, owner.UID, owner.GID); err != nil {
		return managedArchiveEntry{}, 0, err
	}
	return managedArchiveEntry{Name: name, Mode: mode, SHA256: hex.EncodeToString(hasher.Sum(nil))}, written, nil
}

func validateManagedArchiveLimits(name string, count int, extracted, compressed int64) error {
	depth := strings.Count(strings.Trim(name, "/"), "/") + 1
	if count > managedArchiveMaxFiles || depth > managedArchiveMaxDepth || extracted > managedArchiveMaxExtracted || (compressed > 0 && extracted > compressed*managedArchiveMaxRatio && extracted > 1<<20) {
		return managedArchiveLimitError()
	}
	return nil
}

func managedArchiveLimitError() error {
	return errors.New("managed archive exceeds file count, depth, extracted size, or compression ratio limits")
}

func nonEmptyManagedArchive(entries []managedArchiveEntry) ([]managedArchiveEntry, error) {
	if len(entries) == 0 {
		return nil, errors.New("managed archive is empty")
	}
	return entries, nil
}

type treeHashItem struct {
	Name   string
	Dir    bool
	Mode   os.FileMode
	SHA256 string
}

func managedArchiveTreeHash(entries []managedArchiveEntry) string {
	items := map[string]treeHashItem{}
	for _, entry := range entries {
		addImplicitTreeDirs(items, entry.Name)
		item := treeHashItem{Name: entry.Name, Dir: entry.Dir, Mode: entry.Mode.Perm()}
		if !entry.Dir {
			item.SHA256 = entry.SHA256
		}
		items[entry.Name] = item
	}
	return treeHash(items)
}

func directoryTreeHash(root string) (string, error) {
	items := map[string]treeHashItem{}
	err := filepath.WalkDir(root, func(filePath string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if filePath == root {
			return nil
		}
		rel, err := filepath.Rel(root, filePath)
		if err != nil {
			return err
		}
		name := filepath.ToSlash(rel)
		info, err := entry.Info()
		if err != nil {
			return err
		}
		item := treeHashItem{Name: name, Dir: entry.IsDir(), Mode: info.Mode().Perm()}
		if !entry.IsDir() {
			sum, err := fileSHA256Hex(filePath)
			if err != nil {
				return err
			}
			item.SHA256 = sum
		}
		items[name] = item
		return nil
	})
	if err != nil {
		return "", err
	}
	return treeHash(items), nil
}

func addImplicitTreeDirs(items map[string]treeHashItem, name string) {
	dir := path.Dir(name)
	if dir == "." || dir == "/" {
		return
	}
	parts := strings.Split(dir, "/")
	current := ""
	for _, part := range parts {
		if part == "" {
			continue
		}
		if current == "" {
			current = part
		} else {
			current += "/" + part
		}
		if _, ok := items[current]; !ok {
			items[current] = treeHashItem{Name: current, Dir: true, Mode: 0o700}
		}
	}
}

func treeHash(items map[string]treeHashItem) string {
	names := make([]string, 0, len(items))
	for name := range items {
		names = append(names, name)
	}
	sort.Strings(names)
	hash := sha256.New()
	for _, name := range names {
		item := items[name]
		_, _ = fmt.Fprintf(hash, "%s\x00%t\x00%04o\x00%s\x00", item.Name, item.Dir, item.Mode.Perm(), item.SHA256)
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func cleanManagedArchiveEntryName(value string) (string, bool) {
	value = strings.ReplaceAll(strings.TrimSpace(value), "\\", "/")
	value = strings.TrimPrefix(value, "/")
	cleaned := path.Clean(value)
	if cleaned == "." {
		return "", true
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", false
	}
	return cleaned, true
}

func archiveEntryMode(mode os.FileMode, dir bool) os.FileMode {
	perm := mode.Perm()
	if perm != 0 {
		return perm
	}
	if dir {
		return 0o755
	}
	return 0o644
}

func looksLikeZip(content []byte) bool {
	return len(content) >= 4 && content[0] == 'P' && content[1] == 'K'
}

func sha256Hex(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func fileSHA256Hex(filePath string) (string, error) {
	file, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func formatFileMode(mode os.FileMode) string {
	return fmt.Sprintf("%04o", mode.Perm())
}

func cloneInt(value *int) *int {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func safeRuntimePath(root, appID, instanceID, area, rel string) (string, error) {
	if _, err := safeApplicationInstanceDir(root, appID, instanceID); err != nil {
		return "", err
	}
	rel = path.Clean(strings.TrimPrefix(rel, "/"))
	if rel == "." || strings.HasPrefix(rel, "../") || rel == ".." {
		return "", errors.New("runtime file path must stay inside the application workspace")
	}
	base := filepath.Join(root, appID, area)
	target := filepath.Join(base, filepath.FromSlash(rel))
	cleanBase, err := filepath.Abs(base)
	if err != nil {
		return "", err
	}
	cleanTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if cleanTarget != cleanBase && !strings.HasPrefix(cleanTarget, cleanBase+string(os.PathSeparator)) {
		return "", errors.New("runtime file path escapes the application workspace")
	}
	return cleanTarget, nil
}

func safeApplicationRuntimeDir(root, appID, area string) (string, error) {
	appID = strings.TrimSpace(appID)
	area = strings.TrimSpace(area)
	if appID == "" || strings.ContainsAny(appID, `/\`) || area == "" || strings.ContainsAny(area, `/\`) {
		return "", errors.New("runtime application path is invalid")
	}
	base := filepath.Join(root, appID)
	target := filepath.Join(base, area)
	cleanBase, err := filepath.Abs(base)
	if err != nil {
		return "", err
	}
	cleanTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if cleanTarget != cleanBase && !strings.HasPrefix(cleanTarget, cleanBase+string(os.PathSeparator)) {
		return "", errors.New("runtime application path escapes the application workspace")
	}
	return cleanTarget, nil
}

func safeApplicationRootDir(root, appID string) (string, error) {
	appID = strings.TrimSpace(appID)
	if appID == "" || strings.ContainsAny(appID, `/\`) {
		return "", errors.New("runtime application path is invalid")
	}
	target := filepath.Join(root, appID)
	cleanRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	cleanTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if cleanTarget != cleanRoot && !strings.HasPrefix(cleanTarget, cleanRoot+string(os.PathSeparator)) {
		return "", errors.New("runtime application path escapes the runtime root")
	}
	return cleanTarget, nil
}

func safeApplicationInstanceDir(root, appID, instanceID string) (string, error) {
	appID = strings.TrimSpace(appID)
	instanceID = strings.TrimSpace(instanceID)
	if appID == "" || strings.ContainsAny(appID, `/\`) || instanceID == "" || strings.ContainsAny(instanceID, `/\`) {
		return "", errors.New("runtime application path is invalid")
	}
	base, err := safeApplicationRootDir(root, appID)
	if err != nil {
		return "", err
	}
	return base, nil
}

func safeLegacyApplicationInstanceDir(root, appID, instanceID string) (string, error) {
	base, err := safeApplicationInstanceDir(root, appID, instanceID)
	if err != nil {
		return "", err
	}
	target := filepath.Join(base, "instances", strings.TrimSpace(instanceID))
	cleanTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(cleanTarget, base+string(os.PathSeparator)) {
		return "", errors.New("legacy runtime path escapes the application workspace")
	}
	return cleanTarget, nil
}

func (r *LocalRuntime) migrateLegacyInstanceWorkspace(appID, instanceID string) error {
	legacyDir, err := safeLegacyApplicationInstanceDir(r.root, appID, instanceID)
	if err != nil {
		return err
	}
	appDir, err := safeApplicationInstanceDir(r.root, appID, instanceID)
	if err != nil {
		return err
	}
	for _, area := range []string{"files", "archives", "manifest", "state"} {
		source := filepath.Join(legacyDir, area)
		if _, err := os.Stat(source); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return err
		}
		target := filepath.Join(appDir, area)
		if _, err := os.Stat(target); err == nil {
			return fmt.Errorf("legacy and current application workspace both contain %s", area)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err := os.Rename(source, target); err != nil {
			return fmt.Errorf("migrate legacy application workspace %s: %w", area, err)
		}
	}
	return r.removeLegacyInstanceWorkspace(appID, instanceID)
}

// migrateLegacyPersistentWorkspace discovers the single legacy instance on
// this node so archive/restore work before another apply has had a chance to
// migrate the old layout. Multiple legacy copies or simultaneous old/new
// trees are rejected to avoid choosing or overwriting data silently.
func (r *LocalRuntime) migrateLegacyPersistentWorkspace(appID string) error {
	appDir, err := safeApplicationRootDir(r.root, appID)
	if err != nil {
		return err
	}
	instancesDir := filepath.Join(appDir, "instances")
	entries, err := os.ReadDir(instancesDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	legacyPersistentDirs := []string{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		legacyDir, err := safeLegacyApplicationInstanceDir(r.root, appID, entry.Name())
		if err != nil {
			return err
		}
		persistentDir := filepath.Join(legacyDir, "persistent")
		if _, err := os.Stat(persistentDir); err == nil {
			legacyPersistentDirs = append(legacyPersistentDirs, persistentDir)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if len(legacyPersistentDirs) == 0 {
		return nil
	}
	if len(legacyPersistentDirs) > 1 {
		return errors.New("multiple legacy application persistent directories found")
	}
	target := filepath.Join(appDir, "persistent")
	if _, err := os.Stat(target); err == nil {
		return errors.New("legacy and current application workspace both contain persistent data")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.Rename(legacyPersistentDirs[0], target); err != nil {
		return fmt.Errorf("migrate legacy application workspace persistent: %w", err)
	}
	return nil
}

func (r *LocalRuntime) removeLegacyInstanceWorkspace(appID, instanceID string) error {
	legacyDir, err := safeLegacyApplicationInstanceDir(r.root, appID, instanceID)
	if err != nil {
		return err
	}
	if err := os.Remove(legacyDir); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	instancesDir := filepath.Dir(legacyDir)
	if err := os.Remove(instancesDir); err != nil && !errors.Is(err, os.ErrNotExist) && !isDirectoryNotEmpty(err) {
		return err
	}
	return nil
}

func (r *LocalRuntime) removeApplicationWorkspace(appID, instanceID string) error {
	appDir, err := safeApplicationInstanceDir(r.root, appID, instanceID)
	if err != nil {
		return err
	}
	for _, area := range []string{"files", "archives", "manifest", "state"} {
		if err := os.RemoveAll(filepath.Join(appDir, area)); err != nil {
			return err
		}
	}
	legacyDir, err := safeLegacyApplicationInstanceDir(r.root, appID, instanceID)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(legacyDir); err != nil {
		return err
	}
	instancesDir := filepath.Dir(legacyDir)
	if err := os.Remove(instancesDir); err != nil && !errors.Is(err, os.ErrNotExist) && !isDirectoryNotEmpty(err) {
		return err
	}
	if err := os.Remove(appDir); err != nil && !errors.Is(err, os.ErrNotExist) && !isDirectoryNotEmpty(err) {
		return err
	}
	return nil
}

func isDirectoryNotEmpty(err error) bool {
	message := strings.ToLower(err.Error())
	return errors.Is(err, os.ErrExist) || strings.Contains(message, "directory not empty") || strings.Contains(message, "not empty")
}

func safePersistentMountDir(root, appID, source string) (string, error) {
	appID = strings.TrimSpace(appID)
	source = strings.TrimSpace(source)
	if appID == "" || strings.ContainsAny(appID, `/\`) || source == "" {
		return "", errors.New("persistent mount path is invalid")
	}
	base := filepath.Join(root, appID, "persistent")
	target := filepath.Clean(source)
	cleanBase, err := filepath.Abs(base)
	if err != nil {
		return "", err
	}
	cleanTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if cleanTarget != cleanBase && !strings.HasPrefix(cleanTarget, cleanBase+string(os.PathSeparator)) {
		return "", errors.New("persistent mount path escapes the persistent directory")
	}
	return cleanTarget, nil
}

func safeArchiveTarget(base, name string) (string, error) {
	name = path.Clean(strings.TrimPrefix(strings.ReplaceAll(name, "\\", "/"), "/"))
	if name == "." || strings.HasPrefix(name, "../") || name == ".." {
		return "", errors.New("archive path must stay inside the persistent directory")
	}
	target := filepath.Join(base, filepath.FromSlash(name))
	cleanBase, err := filepath.Abs(base)
	if err != nil {
		return "", err
	}
	cleanTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if cleanTarget != cleanBase && !strings.HasPrefix(cleanTarget, cleanBase+string(os.PathSeparator)) {
		return "", errors.New("archive path escapes the persistent directory")
	}
	return cleanTarget, nil
}

func containerNameForInstance(instanceID string) string {
	instanceID = strings.TrimSpace(instanceID)
	if instanceID == "" {
		return "panel-unknown"
	}
	if strings.HasPrefix(instanceID, "panel-") {
		return instanceID
	}
	return "panel-" + sanitizeContainerPart(instanceID)
}

type dockerAPIClient struct {
	host        string
	client      *http.Client
	pullClient  *http.Client
	eventClient *http.Client
}

func newDockerAPIClient(host string) (*dockerAPIClient, error) {
	u, err := url.Parse(host)
	if err != nil {
		return nil, err
	}
	switch u.Scheme {
	case "unix":
		socketPath := u.Path
		if socketPath == "" {
			socketPath = strings.TrimPrefix(host, "unix://")
		}
		if socketPath == "" {
			socketPath = "/var/run/docker.sock"
		}
		transport := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", socketPath)
			},
		}
		pullTransport := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", socketPath)
			},
		}
		return &dockerAPIClient{
			host:        host,
			client:      &http.Client{Transport: transport, Timeout: 2 * time.Minute},
			pullClient:  &http.Client{Transport: pullTransport, Timeout: dockerImagePullTimeout},
			eventClient: &http.Client{Transport: cloneDockerTransport(transport)},
		}, nil
	case "http", "https":
		return &dockerAPIClient{
			host:        host,
			client:      &http.Client{Timeout: 2 * time.Minute},
			pullClient:  &http.Client{Timeout: dockerImagePullTimeout},
			eventClient: &http.Client{},
		}, nil
	default:
		return nil, fmt.Errorf("unsupported docker host %q", host)
	}
}

func cloneDockerTransport(base *http.Transport) *http.Transport {
	if base == nil {
		return nil
	}
	return base.Clone()
}

func (c *dockerAPIClient) ping(ctx context.Context) error {
	req, err := c.newRequest(ctx, http.MethodGet, "/_ping", nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("docker ping failed: %s", res.Status)
	}
	return nil
}

func (c *dockerAPIClient) pullImage(ctx context.Context, image string) error {
	return c.pullImageWithAuth(ctx, image, "", "", "")
}

func dockerPullImageQuery(image string) url.Values {
	fromImage, tag := dockerPullImageParts(strings.TrimSpace(image))
	query := url.Values{}
	query.Set("fromImage", fromImage)
	if tag != "" {
		query.Set("tag", tag)
	}
	return query
}

func dockerPullImageParts(image string) (string, string) {
	if image == "" || strings.Contains(image, "@") {
		return image, ""
	}
	lastSlash := strings.LastIndex(image, "/")
	lastColon := strings.LastIndex(image, ":")
	if lastColon > lastSlash {
		fromImage := image[:lastColon]
		tag := image[lastColon+1:]
		if fromImage == "" || tag == "" {
			return image, ""
		}
		return fromImage, tag
	}
	return image, "latest"
}

func (c *dockerAPIClient) createContainer(ctx context.Context, spec appruntime.Spec) (string, error) {
	binds, err := dockerBinds(defaultRuntimeRoot, spec)
	if err != nil {
		return "", err
	}
	payload := dockerCreateRequest{
		Image:        spec.Image,
		Env:          dockerEnv(spec.Env),
		Entrypoint:   append([]string(nil), spec.Entrypoint...),
		Cmd:          append([]string(nil), spec.Command...),
		WorkingDir:   strings.TrimSpace(spec.Workdir),
		ExposedPorts: dockerExposedPorts(spec.Ports),
		Labels: map[string]string{
			"panel.application.managed":     "true",
			"panel.application.id":          spec.ApplicationID,
			"panel.application.instance.id": spec.InstanceID,
			"panel.application.generation":  strconv.Itoa(spec.Generation),
			"panel.application.spec.hash":   spec.SpecHash,
		},
		HostConfig: dockerHostConfig{
			Binds:        binds,
			PortBindings: dockerPortBindings(spec.Ports),
			NetworkMode:  managedBridgeNetwork,
			Privileged:   spec.Privileged,
			CapAdd:       append([]string(nil), spec.CapAdd...),
		},
	}
	if spec.Resources.MemoryMB > 0 {
		payload.HostConfig.Memory = int64(spec.Resources.MemoryMB) * 1024 * 1024
	}
	if spec.Resources.CPU > 0 {
		payload.HostConfig.NanoCPUs = int64(spec.Resources.CPU) * 1_000_000
	}
	query := url.Values{}
	query.Set("name", spec.ContainerName)
	body, _ := json.Marshal(payload)
	req, err := c.newRequest(ctx, http.MethodPost, "/containers/create?"+query.Encode(), bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", dockerError(res, "create container")
	}
	var out struct {
		ID string `json:"Id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return "", err
	}
	return out.ID, nil
}

func (c *dockerAPIClient) startContainer(ctx context.Context, id string) error {
	err := c.emptyPost(ctx, "/containers/"+url.PathEscape(id)+"/start", "start container")
	if isDockerNotModified(err) {
		return nil
	}
	return err
}

func (c *dockerAPIClient) stopContainer(ctx context.Context, name string, timeout int) error {
	query := url.Values{}
	query.Set("t", strconv.Itoa(timeout))
	err := c.emptyPost(ctx, "/containers/"+url.PathEscape(name)+"/stop?"+query.Encode(), "stop container")
	if isDockerNotModified(err) {
		return nil
	}
	return err
}

func (c *dockerAPIClient) restartContainer(ctx context.Context, name string, timeout int) error {
	query := url.Values{}
	query.Set("t", strconv.Itoa(timeout))
	return c.emptyPost(ctx, "/containers/"+url.PathEscape(name)+"/restart?"+query.Encode(), "restart container")
}

func (c *dockerAPIClient) removeContainer(ctx context.Context, name string, force bool) error {
	query := url.Values{}
	if force {
		query.Set("force", "true")
	}
	query.Set("v", "true")
	req, err := c.newRequest(ctx, http.MethodDelete, "/containers/"+url.PathEscape(name)+"?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return dockerNotFound{name}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "remove container")
	}
	return nil
}

func (c *dockerAPIClient) inspectContainer(ctx context.Context, name string) (dockerInspectResponse, error) {
	req, err := c.newRequest(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/json", nil)
	if err != nil {
		return dockerInspectResponse{}, err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return dockerInspectResponse{}, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return dockerInspectResponse{}, dockerNotFound{name}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerInspectResponse{}, dockerError(res, "inspect container")
	}
	var out dockerInspectResponse
	return out, json.NewDecoder(res.Body).Decode(&out)
}

type dockerExecResult struct {
	ExitCode int
	Output   string
}

func (c *dockerAPIClient) execContainer(ctx context.Context, containerName string, command []string) (dockerExecResult, error) {
	if len(command) == 0 {
		return dockerExecResult{}, errors.New("container command is required")
	}
	createBody, _ := json.Marshal(map[string]any{
		"AttachStdout": true,
		"AttachStderr": true,
		"Tty":          true,
		"Cmd":          command,
	})
	req, err := c.newRequest(ctx, http.MethodPost, "/containers/"+url.PathEscape(containerName)+"/exec", bytes.NewReader(createBody))
	if err != nil {
		return dockerExecResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.client.Do(req)
	if err != nil {
		return dockerExecResult{}, err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerExecResult{}, dockerError(res, "create container exec")
	}
	var created struct {
		ID string `json:"Id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		return dockerExecResult{}, err
	}
	if strings.TrimSpace(created.ID) == "" {
		return dockerExecResult{}, errors.New("docker exec id is empty")
	}
	startBody, _ := json.Marshal(map[string]any{"Detach": false, "Tty": true})
	startReq, err := c.newRequest(ctx, http.MethodPost, "/exec/"+url.PathEscape(created.ID)+"/start", bytes.NewReader(startBody))
	if err != nil {
		return dockerExecResult{}, err
	}
	startReq.Header.Set("Content-Type", "application/json")
	startRes, err := c.client.Do(startReq)
	if err != nil {
		return dockerExecResult{}, err
	}
	defer startRes.Body.Close()
	if startRes.StatusCode < 200 || startRes.StatusCode >= 300 {
		return dockerExecResult{}, dockerError(startRes, "start container exec")
	}
	output, err := io.ReadAll(io.LimitReader(startRes.Body, maxRuntimeCommandOutput+1))
	if err != nil {
		return dockerExecResult{}, err
	}
	if len(output) > maxRuntimeCommandOutput {
		return dockerExecResult{}, errors.New("container command output exceeds limit")
	}
	inspectReq, err := c.newRequest(ctx, http.MethodGet, "/exec/"+url.PathEscape(created.ID)+"/json", nil)
	if err != nil {
		return dockerExecResult{}, err
	}
	inspectRes, err := c.client.Do(inspectReq)
	if err != nil {
		return dockerExecResult{}, err
	}
	defer inspectRes.Body.Close()
	if inspectRes.StatusCode < 200 || inspectRes.StatusCode >= 300 {
		return dockerExecResult{}, dockerError(inspectRes, "inspect container exec")
	}
	var inspected struct {
		Running  bool `json:"Running"`
		ExitCode int  `json:"ExitCode"`
	}
	if err := json.NewDecoder(inspectRes.Body).Decode(&inspected); err != nil {
		return dockerExecResult{}, err
	}
	if inspected.Running {
		return dockerExecResult{}, errors.New("container command is still running")
	}
	return dockerExecResult{ExitCode: inspected.ExitCode, Output: string(output)}, nil
}

func (c *dockerAPIClient) containerLogs(ctx context.Context, name string, tail int) (string, error) {
	query := url.Values{}
	query.Set("stdout", "true")
	query.Set("stderr", "true")
	query.Set("tail", strconv.Itoa(tail))
	req, err := c.newRequest(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/logs?"+query.Encode(), nil)
	if err != nil {
		return "", err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return "", dockerNotFound{name}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", dockerError(res, "read container logs")
	}
	return decodeDockerLogsReader(res.Body)
}

func (c *dockerAPIClient) emptyPost(ctx context.Context, endpoint, action string) error {
	req, err := c.newRequest(ctx, http.MethodPost, endpoint, nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return dockerNotFound{endpoint}
	}
	if res.StatusCode == http.StatusNotModified {
		return dockerNotModified{endpoint}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, action)
	}
	return nil
}

func (c *dockerAPIClient) listContainers(ctx context.Context) ([]agentcontract.DockerContainer, error) {
	var out []agentcontract.DockerContainer
	if err := c.getJSON(ctx, "/containers/json?all=true", "list containers", &out); err != nil {
		return nil, err
	}
	if out == nil {
		out = []agentcontract.DockerContainer{}
	}
	return out, nil
}

func (c *dockerAPIClient) watchContainerEvents(ctx context.Context, out chan<- struct{}) error {
	filters, _ := json.Marshal(map[string][]string{
		"type":  {"container"},
		"event": {"create", "start", "stop", "die", "destroy", "restart", "kill", "pause", "unpause"},
	})
	query := url.Values{}
	query.Set("filters", string(filters))
	req, err := c.newRequest(ctx, http.MethodGet, "/events?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	client := c.eventClient
	if client == nil {
		client = c.client
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "watch container events")
	}
	decoder := json.NewDecoder(res.Body)
	for ctx.Err() == nil {
		var event map[string]any
		if err := decoder.Decode(&event); err != nil {
			if errors.Is(err, io.EOF) && ctx.Err() != nil {
				return nil
			}
			return err
		}
		select {
		case out <- struct{}{}:
		default:
		}
	}
	return ctx.Err()
}

func (c *dockerAPIClient) watchImageEvents(ctx context.Context, out chan<- struct{}) error {
	filters, _ := json.Marshal(map[string][]string{
		"type":  {"image"},
		"event": {"pull", "tag", "untag", "delete", "import", "load", "save"},
	})
	query := url.Values{}
	query.Set("filters", string(filters))
	req, err := c.newRequest(ctx, http.MethodGet, "/events?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	client := c.eventClient
	if client == nil {
		client = c.client
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "watch image events")
	}
	decoder := json.NewDecoder(res.Body)
	for ctx.Err() == nil {
		var event map[string]any
		if err := decoder.Decode(&event); err != nil {
			if errors.Is(err, io.EOF) && ctx.Err() != nil {
				return nil
			}
			return err
		}
		select {
		case out <- struct{}{}:
		default:
		}
	}
	return ctx.Err()
}

func (c *dockerAPIClient) listImages(ctx context.Context) ([]agentcontract.DockerImage, error) {
	var out []agentcontract.DockerImage
	if err := c.getJSON(ctx, "/images/json?all=true", "list images", &out); err != nil {
		return nil, err
	}
	if out == nil {
		out = []agentcontract.DockerImage{}
	}
	return out, nil
}

type dockerImageInspectResponse struct {
	ID          string   `json:"Id"`
	RepoTags    []string `json:"RepoTags"`
	RepoDigests []string `json:"RepoDigests"`
	Config      struct {
		User string `json:"User"`
	} `json:"Config"`
}

// inspectImage reads image metadata, including the registry RepoDigests that
// carry the digest actually observed for the running image.
func (c *dockerAPIClient) inspectImage(ctx context.Context, id string) (dockerImageInspectResponse, error) {
	var out dockerImageInspectResponse
	if err := c.getJSON(ctx, "/images/"+url.PathEscape(id)+"/json", "inspect image", &out); err != nil {
		return dockerImageInspectResponse{}, err
	}
	return out, nil
}

func (c *dockerAPIClient) removeImage(ctx context.Context, id string) error {
	query := url.Values{}
	query.Set("force", "false")
	req, err := c.newRequest(ctx, http.MethodDelete, "/images/"+url.PathEscape(id)+"?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "remove image")
	}
	return nil
}

func (c *dockerAPIClient) listNetworks(ctx context.Context) ([]agentcontract.DockerNetwork, error) {
	var out []agentcontract.DockerNetwork
	if err := c.getJSON(ctx, "/networks", "list networks", &out); err != nil {
		return nil, err
	}
	if out == nil {
		out = []agentcontract.DockerNetwork{}
	}
	return out, nil
}

func (c *dockerAPIClient) listVolumes(ctx context.Context) ([]agentcontract.DockerVolume, error) {
	var raw struct {
		Volumes []agentcontract.DockerVolume `json:"Volumes"`
	}
	if err := c.getJSON(ctx, "/volumes", "list volumes", &raw); err != nil {
		return nil, err
	}
	containers, err := c.listContainers(ctx)
	if err != nil {
		return nil, err
	}
	counts := map[string]int{}
	for _, container := range containers {
		for _, mount := range container.Mounts {
			if mount.Type == "volume" && mount.Name != "" {
				counts[mount.Name]++
			}
		}
	}
	for i := range raw.Volumes {
		raw.Volumes[i].ContainerCount = counts[raw.Volumes[i].Name]
		raw.Volumes[i].InUse = raw.Volumes[i].ContainerCount > 0
	}
	if raw.Volumes == nil {
		raw.Volumes = []agentcontract.DockerVolume{}
	}
	return raw.Volumes, nil
}

type dockerVolumeCreateRequest struct {
	Name       string            `json:"Name"`
	Driver     string            `json:"Driver"`
	DriverOpts map[string]string `json:"DriverOpts"`
	Labels     map[string]string `json:"Labels"`
}

func (c *dockerAPIClient) createVolume(ctx context.Context, name string, opts, labels map[string]string) error {
	payload := dockerVolumeCreateRequest{
		Name:       name,
		Driver:     "local",
		DriverOpts: opts,
		Labels:     labels,
	}
	body, _ := json.Marshal(payload)
	req, err := c.newRequest(ctx, http.MethodPost, "/volumes/create", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusConflict {
		return nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "create volume")
	}
	return nil
}
func (c *dockerAPIClient) removeVolume(ctx context.Context, name string) error {
	req, err := c.newRequest(ctx, http.MethodDelete, "/volumes/"+url.PathEscape(name), nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "remove volume")
	}
	return nil
}

func (c *dockerAPIClient) getJSON(ctx context.Context, endpoint, action string, out any) error {
	req, err := c.newRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, action)
	}
	return json.NewDecoder(res.Body).Decode(out)
}

func (c *dockerAPIClient) newRequest(ctx context.Context, method, endpoint string, body io.Reader) (*http.Request, error) {
	target := "http://docker" + endpoint
	if strings.HasPrefix(c.host, "http://") || strings.HasPrefix(c.host, "https://") {
		target = strings.TrimRight(c.host, "/") + endpoint
	}
	return http.NewRequestWithContext(ctx, method, target, body)
}

type dockerCreateRequest struct {
	Image        string              `json:"Image"`
	Env          []string            `json:"Env,omitempty"`
	Entrypoint   []string            `json:"Entrypoint,omitempty"`
	Cmd          []string            `json:"Cmd,omitempty"`
	WorkingDir   string              `json:"WorkingDir,omitempty"`
	ExposedPorts map[string]struct{} `json:"ExposedPorts,omitempty"`
	Labels       map[string]string   `json:"Labels,omitempty"`
	HostConfig   dockerHostConfig    `json:"HostConfig"`
}

type dockerHostConfig struct {
	Binds        []string                       `json:"Binds,omitempty"`
	PortBindings map[string][]map[string]string `json:"PortBindings,omitempty"`
	NetworkMode  string                         `json:"NetworkMode,omitempty"`
	Privileged   bool                           `json:"Privileged,omitempty"`
	CapAdd       []string                       `json:"CapAdd,omitempty"`
	Memory       int64                          `json:"Memory,omitempty"`
	NanoCPUs     int64                          `json:"NanoCpus,omitempty"`
}

func (c *dockerAPIClient) ensureManagedNetwork(ctx context.Context) error {
	if err := c.inspectNetwork(ctx, managedBridgeNetwork); err == nil {
		return nil
	} else if !isDockerNotFound(err) {
		return err
	}
	return c.createNetwork(ctx, managedBridgeNetwork)
}

func (c *dockerAPIClient) inspectNetwork(ctx context.Context, name string) error {
	req, err := c.newRequest(ctx, http.MethodGet, "/networks/"+url.PathEscape(name), nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return dockerNotFound{name}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "inspect network")
	}
	_, _ = io.Copy(io.Discard, res.Body)
	return nil
}

func (c *dockerAPIClient) createNetwork(ctx context.Context, name string) error {
	body, _ := json.Marshal(map[string]any{
		"Name":       name,
		"Driver":     "bridge",
		"Attachable": true,
		"Labels": map[string]string{
			"panel.managed": "true",
		},
	})
	req, err := c.newRequest(ctx, http.MethodPost, "/networks/create", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		err := dockerError(res, "create network")
		if isDockerAlreadyExists(err) {
			return nil
		}
		return err
	}
	_, _ = io.Copy(io.Discard, res.Body)
	return nil
}

type dockerInspectResponse struct {
	ID      string `json:"Id"`
	Name    string `json:"Name"`
	Created string `json:"Created"`
	// Image is the immutable ID (sha256:...) of the image the container was
	// created from; Config.Image is the reference/tag that was requested.
	Image  string `json:"Image"`
	Config struct {
		Image  string            `json:"Image"`
		Labels map[string]string `json:"Labels"`
	} `json:"Config"`
	HostConfig struct {
		NetworkMode string   `json:"NetworkMode"`
		Binds       []string `json:"Binds"`
	} `json:"HostConfig"`
	NetworkSettings struct {
		IPAddress string `json:"IPAddress"`
		Networks  map[string]struct {
			IPAddress string `json:"IPAddress"`
		} `json:"Networks"`
	} `json:"NetworkSettings"`
	State struct {
		Status     string `json:"Status"`
		Running    bool   `json:"Running"`
		Pid        int    `json:"Pid"`
		ExitCode   int    `json:"ExitCode"`
		Error      string `json:"Error"`
		StartedAt  string `json:"StartedAt"`
		FinishedAt string `json:"FinishedAt"`
	} `json:"State"`
}

func dockerEnv(env map[string]string) []string {
	out := make([]string, 0, len(env))
	for key, value := range env {
		out = append(out, key+"="+value)
	}
	return out
}

func dockerExposedPorts(ports []appruntime.Port) map[string]struct{} {
	out := map[string]struct{}{}
	for _, port := range ports {
		if port.ContainerPort <= 0 {
			continue
		}
		out[dockerPortKey(port)] = struct{}{}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func dockerPortBindings(ports []appruntime.Port) map[string][]map[string]string {
	out := map[string][]map[string]string{}
	for _, port := range ports {
		if port.ContainerPort <= 0 || port.HostPort <= 0 {
			continue
		}
		out[dockerPortKey(port)] = []map[string]string{{"HostPort": strconv.Itoa(port.HostPort)}}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func dockerPortKey(port appruntime.Port) string {
	proto := strings.TrimSpace(port.Protocol)
	if proto == "" {
		proto = "tcp"
	}
	return strconv.Itoa(port.ContainerPort) + "/" + proto
}

func dockerBinds(root string, spec appruntime.Spec) ([]string, error) {
	binds := []string{}
	for _, mount := range spec.Mounts {
		if strings.TrimSpace(mount.Target) == "" || strings.TrimSpace(mount.Source) == "" {
			continue
		}
		source := mount.Source
		switch mount.Type {
		case "managed_file":
			base, err := safeApplicationRuntimeDir(root, spec.ApplicationID, "files")
			if err != nil {
				return nil, err
			}
			rel := path.Clean(strings.TrimPrefix(mount.Source, "/"))
			if rel == "." || rel == ".." || strings.HasPrefix(rel, "../") {
				return nil, errors.New("managed_file mount source must stay inside the application workspace")
			}
			target := filepath.Join(base, filepath.FromSlash(rel))
			cleanTarget, err := filepath.Abs(target)
			if err != nil {
				return nil, err
			}
			if cleanTarget != base && !strings.HasPrefix(cleanTarget, base+string(os.PathSeparator)) {
				return nil, errors.New("managed_file mount source escapes the application workspace")
			}
			source = cleanTarget
		case "host", "persistent":
			source = mount.Source
		case "nfs":
			source = nfsVolumeName(mount.Source, mount.Target)
		}
		mode := "rw"
		if mount.ReadOnly {
			mode = "ro"
		}
		binds = append(binds, source+":"+mount.Target+":"+mode)
	}
	return binds, nil
}

func dockerStateToRuntime(status string, running bool, exitCode int) string {
	if running || status == "running" {
		return appruntime.StatusRunning
	}
	switch status {
	case "created", "restarting", "paused":
		return appruntime.StatusPending
	case "exited":
		if exitCode == 0 {
			return appruntime.StatusStopped
		}
		return appruntime.StatusFailed
	case "dead":
		return appruntime.StatusFailed
	default:
		if status == "" {
			return appruntime.StatusUnknown
		}
		return status
	}
}

type dockerErrorResponse struct {
	Message string `json:"message"`
	Error   string `json:"error"`
}

func dockerError(res *http.Response, action string) error {
	var er dockerErrorResponse
	raw, _ := io.ReadAll(res.Body)
	_ = json.Unmarshal(raw, &er)
	msg := firstNonEmpty(er.Message, er.Error, strings.TrimSpace(string(raw)), res.Status)
	return fmt.Errorf("%s failed: %s", action, msg)
}

type dockerNotFound struct{ name string }

func (e dockerNotFound) Error() string { return "docker container not found: " + e.name }

// conflictOccupantIDPattern 匹配 Docker create 冲突消息中的占用容器 ID，
// 形如 `The container name "/x" is already in use by container "abc123"`。
var conflictOccupantIDPattern = regexp.MustCompile(`already in use by container "([A-Za-z0-9][A-Za-z0-9_.-]*)"`)

func isDockerNotFound(err error) bool {
	var nf dockerNotFound
	return errors.As(err, &nf)
}

func isDockerAlreadyExists(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "already exists") || strings.Contains(msg, "is already present")
}

// isDockerNameConflict 判断创建容器/网络时的同名冲突（Docker 409，
// 消息形如 "The container name ... is already in use by container ..."）。
func isDockerNameConflict(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "already in use") || strings.Contains(msg, "name conflict")
}

type dockerNotModified struct{ name string }

func (e dockerNotModified) Error() string {
	return "docker resource already has requested state: " + e.name
}

func isDockerNotModified(err error) bool {
	var target dockerNotModified
	return errors.As(err, &target)
}

// maxDockerLogsBytes is the absolute hard ceiling for one log fetch. It is a
// guard against a misbehaving daemon, not a working buffer size: normal Docker
// log frames are far smaller and frames are streamed with their own sanity cap.
const maxDockerLogsBytes = 16 << 20

// maxDockerLogFrameBytes mirrors the project's command-output limit and is far
// above Docker's default 16 KiB per log line; a frame larger than this is
// treated as malformed and the fetch stops instead of ballooning memory.
const maxDockerLogFrameBytes = 1024 * 1024

// decodeDockerLogsReader streams Docker's 8-byte framed log format directly
// into a string instead of buffering the whole response in memory first. The
// total decoded size is bounded by maxDockerLogsBytes; when that ceiling is
// reached the remaining frames are dropped.
func decodeDockerLogsReader(r io.Reader) (string, error) {
	var out strings.Builder
	var header [8]byte
	for out.Len() < maxDockerLogsBytes {
		n, err := io.ReadFull(r, header[:])
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			if errors.Is(err, io.ErrUnexpectedEOF) {
				out.Write(header[:n])
				rest, readErr := io.ReadAll(io.LimitReader(r, int64(maxDockerLogsBytes-out.Len())))
				out.Write(rest)
				return out.String(), readErr
			}
			return out.String(), err
		}
		size := int(binary.BigEndian.Uint32(header[4:8]))
		if size < 0 || size > maxDockerLogFrameBytes {
			return out.String(), nil
		}
		if size > maxDockerLogsBytes-out.Len() {
			return out.String(), nil
		}
		if _, err := io.CopyN(&out, r, int64(size)); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				break
			}
			return out.String(), err
		}
	}
	return out.String(), nil
}

func sanitizeContainerPart(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var b strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	out := strings.Trim(b.String(), "-_.")
	if out == "" {
		return "runtime"
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func normalizeLogTail(tail int) int {
	if tail <= 0 {
		return 200
	}
	if tail > 10000 {
		return 10000
	}
	return tail
}
