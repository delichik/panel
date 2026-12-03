package applications

import (
	"bytes"
	"context"
	"io"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	agentcontract "panel/internal/agent/contract"
	appruntime "panel/internal/modules/applications/runtime"
	panelerr "panel/internal/platform/errors"
)

const (
	containerFilePreviewMaxBytes  int64 = 256 << 10
	containerFileDownloadMaxBytes int64 = 512 << 20
)

type streamingPersistentArchiveClient interface {
	RuntimePersistentArchiveStream(ctx context.Context, baseURL, applicationID string, onChunk func(filename string, chunk []byte) error) error
}

type containerFSRuntimeClient interface {
	RuntimeContainerListDir(ctx context.Context, baseURL, instanceID, containerName, dirPath string) (agentcontract.RuntimeContainerListDirResponse, error)
	RuntimeContainerReadFileStream(ctx context.Context, baseURL, instanceID, containerName, filePath string, maxBytes int64, onMeta func(agentcontract.RuntimeContainerFileMeta) error, onChunk func([]byte) error) error
}

type ContainerFileEntry struct {
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	Type       string    `json:"type"`
	Size       int64     `json:"size"`
	Mode       string    `json:"mode"`
	ModTime    time.Time `json:"modTime"`
	LinkTarget string    `json:"linkTarget,omitempty"`
}

type ContainerDirResult struct {
	InstanceID    string               `json:"instanceId"`
	ServerID      string               `json:"serverId"`
	ContainerName string               `json:"containerName"`
	Path          string               `json:"path"`
	Entries       []ContainerFileEntry `json:"entries"`
	Truncated     bool                 `json:"truncated"`
}

type ContainerFilePreviewResult struct {
	InstanceID    string    `json:"instanceId"`
	ServerID      string    `json:"serverId"`
	ContainerName string    `json:"containerName"`
	Path          string    `json:"path"`
	Name          string    `json:"name"`
	Size          int64     `json:"size"`
	Mode          string    `json:"mode"`
	ModTime       time.Time `json:"modTime"`
	ContentType   string    `json:"contentType"`
	IsBinary      bool      `json:"isBinary"`
	Truncated     bool      `json:"truncated"`
	Content       string    `json:"content"`
}

// WritePersistentData streams the application's persistent data zip archive
// directly from the node agent into dst without buffering the full archive in
// memory or doing an unnecessary base64 round-trip. writeHeader is invoked once
// the first chunk arrives so pre-stream failures still yield JSON errors.
func (s *Service) WritePersistentData(
	ctx context.Context,
	appID, requestedServerID string,
	writeHeader func(filename string),
	dst io.Writer,
) error {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return err
	}
	if len(app.PersistentServers) == 0 {
		return panelerr.Validation("application_persistent_data_unavailable", "Application does not use persistent storage")
	}
	serverID := strings.TrimSpace(requestedServerID)
	if serverID == "" {
		if len(app.PersistentServers) != 1 {
			return panelerr.Validation("application_persistent_server_required", "Select a node to download persistent data")
		}
		serverID = app.PersistentServers[0]
	}
	if !stringBoolSet(app.PersistentServers)[serverID] {
		return panelerr.Validation("application_persistent_server_invalid", "Selected node is not a recorded persistent data location")
	}
	srv, err := s.servers.Get(ctx, serverID)
	if err != nil {
		return err
	}
	if err := ensureAgentRuntimeReady(srv); err != nil {
		return err
	}
	baseURL, _ := agentURLFromServer(srv)
	defaultFilename := app.Name + "-persistent.zip"

	if streamer, ok := s.runtimeClient.(streamingPersistentArchiveClient); ok {
		headerWritten := false
		err := streamer.RuntimePersistentArchiveStream(ctx, baseURL, app.ID, func(filename string, chunk []byte) error {
			if !headerWritten {
				name := strings.TrimSpace(filename)
				if name == "" {
					name = defaultFilename
				}
				if writeHeader != nil {
					writeHeader(name)
				}
				headerWritten = true
			}
			if len(chunk) > 0 {
				if _, werr := dst.Write(chunk); werr != nil {
					return werr
				}
			}
			return nil
		})
		if err != nil {
			if !headerWritten {
				_ = s.handleAgentError(ctx, srv, err)
				return runtimeOperationError(err)
			}
			return err
		}
		if !headerWritten && writeHeader != nil {
			writeHeader(defaultFilename)
		}
		return nil
	}

	pkg, err := s.PersistentData(ctx, appID, requestedServerID)
	if err != nil {
		return err
	}
	if writeHeader != nil {
		writeHeader(pkg.Filename)
	}
	_, err = dst.Write(pkg.Content)
	return err
}

func (s *Service) resolveContainerFSContext(ctx context.Context, appID, instanceID string) (appruntime.Instance, string, containerFSRuntimeClient, func(error), error) {
	instance, err := s.runtimeInstance(ctx, appID, instanceID)
	if err != nil {
		return appruntime.Instance{}, "", nil, nil, err
	}
	srv, err := s.servers.Get(ctx, instance.ServerID)
	if err != nil {
		return appruntime.Instance{}, "", nil, nil, err
	}
	if err := ensureAgentRuntimeReady(srv); err != nil {
		return appruntime.Instance{}, "", nil, nil, err
	}
	fsClient, ok := s.runtimeClient.(containerFSRuntimeClient)
	if !ok {
		return appruntime.Instance{}, "", nil, nil, panelerr.Validation("application_container_files_unsupported", "Agent client does not support browsing container files")
	}
	baseURL, _ := agentURLFromServer(srv)
	onErr := func(cause error) {
		_ = s.handleAgentError(ctx, srv, cause)
	}
	return instance, baseURL, fsClient, onErr, nil
}

func (s *Service) ListContainerFiles(ctx context.Context, appID, instanceID, dirPath string) (ContainerDirResult, error) {
	if strings.TrimSpace(dirPath) == "" {
		dirPath = "/"
	}
	instance, baseURL, fsClient, onErr, err := s.resolveContainerFSContext(ctx, appID, instanceID)
	if err != nil {
		return ContainerDirResult{}, err
	}
	res, err := fsClient.RuntimeContainerListDir(ctx, baseURL, instance.ID, instance.ContainerName, dirPath)
	if err != nil {
		onErr(err)
		return ContainerDirResult{}, runtimeOperationError(err)
	}
	entries := make([]ContainerFileEntry, 0, len(res.Entries))
	for _, entry := range res.Entries {
		entries = append(entries, ContainerFileEntry{
			Name:       entry.Name,
			Path:       entry.Path,
			Type:       entry.Type,
			Size:       entry.Size,
			Mode:       entry.Mode,
			ModTime:    entry.ModTime,
			LinkTarget: entry.LinkTarget,
		})
	}
	return ContainerDirResult{
		InstanceID:    instance.ID,
		ServerID:      instance.ServerID,
		ContainerName: firstNonEmptyString(res.ContainerName, instance.ContainerName),
		Path:          firstNonEmptyString(res.Path, "/"),
		Entries:       entries,
		Truncated:     res.Truncated,
	}, nil
}

func (s *Service) PreviewContainerFile(ctx context.Context, appID, instanceID, filePath string) (ContainerFilePreviewResult, error) {
	filePath = strings.TrimSpace(filePath)
	if filePath == "" || filePath == "/" {
		return ContainerFilePreviewResult{}, panelerr.Validation("application_container_file_path_required", "Container file path is required")
	}
	instance, baseURL, fsClient, onErr, err := s.resolveContainerFSContext(ctx, appID, instanceID)
	if err != nil {
		return ContainerFilePreviewResult{}, err
	}
	var meta agentcontract.RuntimeContainerFileMeta
	var buf bytes.Buffer
	err = fsClient.RuntimeContainerReadFileStream(
		ctx,
		baseURL,
		instance.ID,
		instance.ContainerName,
		filePath,
		containerFilePreviewMaxBytes,
		func(m agentcontract.RuntimeContainerFileMeta) error {
			meta = m
			return nil
		},
		func(chunk []byte) error {
			_, werr := buf.Write(chunk)
			return werr
		},
	)
	if err != nil {
		onErr(err)
		return ContainerFilePreviewResult{}, runtimeOperationError(err)
	}
	raw := buf.Bytes()
	isBinary, textBytes := detectContainerFileText(raw, meta.Truncated)
	name := firstNonEmptyString(meta.Name, filepath.Base(filePath))
	contentType := inferApplicationFileContentType(name, raw, !isBinary)
	content := ""
	if !isBinary {
		content = string(textBytes)
	}
	return ContainerFilePreviewResult{
		InstanceID:    instance.ID,
		ServerID:      instance.ServerID,
		ContainerName: instance.ContainerName,
		Path:          firstNonEmptyString(meta.Path, filePath),
		Name:          name,
		Size:          meta.Size,
		Mode:          meta.Mode,
		ModTime:       meta.ModTime,
		ContentType:   contentType,
		IsBinary:      isBinary,
		Truncated:     meta.Truncated,
		Content:       content,
	}, nil
}

func (s *Service) WriteContainerFile(
	ctx context.Context,
	appID, instanceID, filePath string,
	writeHeader func(filename, contentType string),
	dst io.Writer,
) error {
	filePath = strings.TrimSpace(filePath)
	if filePath == "" || filePath == "/" {
		return panelerr.Validation("application_container_file_path_required", "Container file path is required")
	}
	instance, baseURL, fsClient, onErr, err := s.resolveContainerFSContext(ctx, appID, instanceID)
	if err != nil {
		return err
	}

	var meta agentcontract.RuntimeContainerFileMeta
	headerWritten := false
	ensureHeader := func(firstChunk []byte) {
		if headerWritten {
			return
		}
		name := firstNonEmptyString(meta.Name, filepath.Base(filePath))
		contentType := inferApplicationFileContentType(name, firstChunk, false)
		if strings.TrimSpace(contentType) == "" {
			contentType = "application/octet-stream"
		}
		if writeHeader != nil {
			writeHeader(name, contentType)
		}
		headerWritten = true
	}

	err = fsClient.RuntimeContainerReadFileStream(
		ctx,
		baseURL,
		instance.ID,
		instance.ContainerName,
		filePath,
		containerFileDownloadMaxBytes,
		func(m agentcontract.RuntimeContainerFileMeta) error {
			meta = m
			return nil
		},
		func(chunk []byte) error {
			ensureHeader(chunk)
			if len(chunk) > 0 {
				if _, werr := dst.Write(chunk); werr != nil {
					return werr
				}
			}
			return nil
		},
	)
	if err != nil {
		if !headerWritten {
			onErr(err)
			return runtimeOperationError(err)
		}
		return err
	}
	ensureHeader(nil)
	return nil
}

func detectContainerFileText(raw []byte, truncated bool) (isBinary bool, textBytes []byte) {
	if len(raw) == 0 {
		return false, nil
	}
	sample := raw
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true, nil
	}
	candidate := raw
	if truncated {
		// Trim up to 3 trailing bytes in case a multi-byte UTF-8 rune was split
		// at the preview byte cap.
		for trim := 0; trim < 4 && len(candidate) > 0 && !utf8.Valid(candidate); trim++ {
			candidate = candidate[:len(candidate)-1]
		}
	}
	if !utf8.Valid(candidate) {
		return true, nil
	}
	return false, candidate
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
