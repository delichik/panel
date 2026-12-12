package applications

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	agentcontract "panel/internal/agent/contract"
)

type streamingFakeRuntimeClient struct {
	fakeRuntimeClient
	streamChunks [][]byte
	streamName   string
	streamErr    error
	listDirRes   agentcontract.RuntimeContainerListDirResponse
	listDirErr   error
	readMeta     agentcontract.RuntimeContainerFileMeta
	readChunks   [][]byte
	readErr      error
	lastDirPath  string
	lastFilePath string
	lastMaxBytes int64
}

func (f *streamingFakeRuntimeClient) RuntimePersistentArchiveStream(
	ctx context.Context,
	baseURL, applicationID string,
	onChunk func(filename string, chunk []byte) error,
) error {
	if f.streamErr != nil {
		return f.streamErr
	}
	for _, chunk := range f.streamChunks {
		if err := onChunk(f.streamName, chunk); err != nil {
			return err
		}
	}
	return nil
}

func (f *streamingFakeRuntimeClient) RuntimeContainerListDir(
	ctx context.Context,
	baseURL, instanceID, containerName, dirPath string,
) (agentcontract.RuntimeContainerListDirResponse, error) {
	f.lastDirPath = dirPath
	if f.listDirErr != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, f.listDirErr
	}
	return f.listDirRes, nil
}

func (f *streamingFakeRuntimeClient) RuntimeContainerReadFileStream(
	ctx context.Context,
	baseURL, instanceID, containerName, filePath string,
	maxBytes int64,
	onMeta func(agentcontract.RuntimeContainerFileMeta) error,
	onChunk func([]byte) error,
) error {
	f.lastFilePath = filePath
	f.lastMaxBytes = maxBytes
	if f.readErr != nil {
		return f.readErr
	}
	if onMeta != nil {
		if err := onMeta(f.readMeta); err != nil {
			return err
		}
	}
	for _, chunk := range f.readChunks {
		if err := onChunk(chunk); err != nil {
			return err
		}
	}
	return nil
}

func TestDetectContainerFileText(t *testing.T) {
	isBin, txt := detectContainerFileText([]byte("hello\nworld"), false)
	if isBin || string(txt) != "hello\nworld" {
		t.Fatalf("expected plain text, got isBin=%v txt=%q", isBin, string(txt))
	}

	isBin, _ = detectContainerFileText([]byte{0x89, 'P', 'N', 'G', 0x00, 0x01}, false)
	if !isBin {
		t.Fatal("expected NUL bytes to be detected as binary")
	}

	// Truncated mid-UTF-8 rune ("中" is E4 B8 AD; cut to E4 B8).
	partial := append([]byte("hi"), 0xe4, 0xb8)
	isBin, txt = detectContainerFileText(partial, true)
	if isBin || string(txt) != "hi" {
		t.Fatalf("expected truncated utf8 text to trim partial rune, got isBin=%v txt=%q", isBin, string(txt))
	}
}

type containerFSFakeHandlerService struct {
	fakeApplicationService
	dirRes      ContainerDirResult
	previewRes  ContainerFilePreviewResult
	fileContent []byte
	fileName    string
	fileType    string
	streamBody  []byte
	streamErr   error
}

func (f *containerFSFakeHandlerService) WritePersistentData(ctx context.Context, id, serverID string, writeHeader func(filename string), dst io.Writer) error {
	if f.streamErr != nil {
		return f.streamErr
	}
	writeHeader("app-1-persistent.zip")
	_, err := dst.Write(f.streamBody)
	return err
}

func (f *containerFSFakeHandlerService) ListContainerFiles(ctx context.Context, appID, instanceID, dirPath string) (ContainerDirResult, error) {
	return f.dirRes, nil
}

func (f *containerFSFakeHandlerService) PreviewContainerFile(ctx context.Context, appID, instanceID, filePath string) (ContainerFilePreviewResult, error) {
	return f.previewRes, nil
}

func (f *containerFSFakeHandlerService) WriteContainerFile(ctx context.Context, appID, instanceID, filePath string, writeHeader func(filename, contentType string), dst io.Writer) error {
	writeHeader(f.fileName, f.fileType)
	_, err := dst.Write(f.fileContent)
	return err
}

func TestHandlerContainerFilesAndStreamingPersistentData(t *testing.T) {
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	fake := &containerFSFakeHandlerService{
		streamBody: []byte("PK-stream-zip"),
		dirRes: ContainerDirResult{
			InstanceID:    "inst-1",
			ServerID:      "srv-1",
			ContainerName: "panel-app-1",
			Path:          "/etc",
			Entries: []ContainerFileEntry{
				{Name: "nginx.conf", Path: "/etc/nginx.conf", Type: "file", Size: 20, Mode: "-rw-r--r--", ModTime: now},
			},
		},
		previewRes: ContainerFilePreviewResult{
			InstanceID:  "inst-1",
			Path:        "/etc/nginx.conf",
			Name:        "nginx.conf",
			Size:        20,
			ContentType: "text/plain; charset=utf-8",
			Content:     "worker_processes 1;\n",
		},
		fileName:    "nginx.conf",
		fileType:    "text/plain; charset=utf-8",
		fileContent: []byte("worker_processes 1;\n"),
	}
	handler := NewHandler(fake)

	// 1. Streaming persistent data download.
	rec := serveTestRoute(handler, http.MethodGet, "/api/v1/applications/app-1/persistent-data?serverId=srv-1", nil)
	if rec.Code != http.StatusOK || rec.Body.String() != "PK-stream-zip" {
		t.Fatalf("streaming persistent download status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 2. Pre-stream error returns JSON error instead of empty 200.
	fake.streamErr = errors.New("agent unreachable")
	errRec := serveTestRoute(handler, http.MethodGet, "/api/v1/applications/app-1/persistent-data?serverId=srv-1", nil)
	if errRec.Code == http.StatusOK {
		t.Fatalf("expected non-200 on pre-stream error, got %d", errRec.Code)
	}
	fake.streamErr = nil

	// 3. List container files.
	listRec := serveTestRoute(handler, http.MethodGet, "/api/v1/applications/app-1/container-files?instanceId=inst-1&path=/etc", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list container files status=%d body=%s", listRec.Code, listRec.Body.String())
	}
	var listEnvelope struct {
		Data ContainerDirResult `json:"data"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listEnvelope); err != nil {
		t.Fatal(err)
	}
	if listEnvelope.Data.Path != "/etc" || len(listEnvelope.Data.Entries) != 1 {
		t.Fatalf("unexpected list response: %+v", listEnvelope.Data)
	}

	// 4. Preview container file.
	prevRec := serveTestRoute(handler, http.MethodGet, "/api/v1/applications/app-1/container-files/preview?instanceId=inst-1&path=/etc/nginx.conf", nil)
	if prevRec.Code != http.StatusOK || !bytes.Contains(prevRec.Body.Bytes(), []byte("worker_processes")) {
		t.Fatalf("preview container file status=%d body=%s", prevRec.Code, prevRec.Body.String())
	}

	// 5. Download container file.
	dlRec := serveTestRoute(handler, http.MethodGet, "/api/v1/applications/app-1/container-files/content?instanceId=inst-1&path=/etc/nginx.conf", nil)
	if dlRec.Code != http.StatusOK || dlRec.Body.String() != "worker_processes 1;\n" {
		t.Fatalf("download container file status=%d body=%q", dlRec.Code, dlRec.Body.String())
	}
	if cd := dlRec.Header().Get("Content-Disposition"); cd == "" {
		t.Fatal("expected Content-Disposition header")
	}

	// Ensure httptest unused check never fires.
	_ = httptest.NewRecorder()
}
