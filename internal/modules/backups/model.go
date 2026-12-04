package backups

import "time"

const MaintenanceStatusSchemaVersion = 1

type MaintenancePhase string

const (
	ModeRestoreRunning = "restore_running"

	BackupKindSystem      = "system"
	BackupKindApplication = "application"

	BackupTriggerManual    = "manual"
	BackupTriggerScheduled = "scheduled"

	PhaseIdle       MaintenancePhase = "idle"
	PhaseCompleted  MaintenancePhase = "completed"
	PhaseFailed     MaintenancePhase = "failed"
	PhasePassword   MaintenancePhase = "password_required"
	PhaseExtracting MaintenancePhase = "extracting"
	PhaseApplying   MaintenancePhase = "applying"
	PhaseReady      MaintenancePhase = "ready"
)

type MaintenanceCapabilities struct {
	CanStart          bool `json:"canStart"`
	CanSubmitPassword bool `json:"canSubmitPassword"`
	CanRetry          bool `json:"canRetry"`
	CanClearPending   bool `json:"canClearPending"`
	CanDownload       bool `json:"canDownload"`
	CanExit           bool `json:"canExit"`
}

type MaintenanceError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

type Manifest struct {
	FormatVersion   int               `json:"formatVersion"`
	Kind            string            `json:"kind,omitempty"`
	PanelVersion    string            `json:"panelVersion"`
	CreatedAt       time.Time         `json:"createdAt"`
	Encrypted       bool              `json:"encrypted"`
	Includes        []string          `json:"includes"`
	Files           []ManifestFile    `json:"files"`
	ApplicationID   string            `json:"applicationId,omitempty"`
	ApplicationName string            `json:"applicationName,omitempty"`
	ServerID        string            `json:"serverId,omitempty"`
	Metadata        map[string]string `json:"metadata,omitempty"`
}

type ManifestFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

type Status struct {
	SchemaVersion       int                     `json:"schemaVersion"`
	Revision            uint64                  `json:"revision"`
	Mode                string                  `json:"mode"`
	Phase               MaintenancePhase        `json:"phase"`
	Progress            int                     `json:"progress"`
	StartedAt           time.Time               `json:"startedAt,omitempty"`
	FinishedAt          time.Time               `json:"finishedAt,omitempty"`
	Error               string                  `json:"error,omitempty"`
	ErrorDetail         *MaintenanceError       `json:"errorDetail,omitempty"`
	Capabilities        MaintenanceCapabilities `json:"capabilities"`
	Retryable           bool                    `json:"retryable"`
	PollAfterMS         int                     `json:"pollAfterMs"`
	RestartSupported    bool                    `json:"restartSupported"`
	Manifest            *Manifest               `json:"manifest,omitempty"`
	ClearPendingBlocked bool                    `json:"-"`
}

type MaintenanceCommandRequest struct {
	ExpectedRevision  *uint64 `json:"expectedRevision,omitempty"`
	ClientOperationID string  `json:"clientOperationId,omitempty"`
}

type BackupRecordItem struct {
	ID              string    `json:"id"`
	Kind            string    `json:"kind"`
	ApplicationID   string    `json:"applicationId,omitempty"`
	ApplicationName string    `json:"applicationName,omitempty"`
	ServerID        string    `json:"serverId,omitempty"`
	ServerName      string    `json:"serverName,omitempty"`
	Filename        string    `json:"filename"`
	RelativePath    string    `json:"relativePath"`
	SizeBytes       int64     `json:"sizeBytes"`
	SHA256          string    `json:"sha256"`
	PanelVersion    string    `json:"panelVersion"`
	FormatVersion   int       `json:"formatVersion"`
	Encrypted       bool      `json:"encrypted"`
	Includes        []string  `json:"includes"`
	FileCount       int       `json:"fileCount"`
	Trigger         string    `json:"trigger"`
	CreatedAt       time.Time `json:"createdAt"`
}

type BackupListResponse struct {
	Items      []BackupRecordItem `json:"items"`
	TotalBytes int64              `json:"totalBytes"`
}

type BackupRunResponse struct {
	TaskID string `json:"taskId"`
}

type BackupAppRunRequest struct {
	ApplicationID string `json:"applicationId,omitempty"`
}

type RestorePreflightResponse struct {
	Manifest         Manifest `json:"manifest"`
	Encrypted        bool     `json:"encrypted"`
	PasswordRequired bool     `json:"passwordRequired"`
	UploadID         string   `json:"uploadId,omitempty"`
}

type RestoreConfirmResponse struct {
	Pending          bool `json:"pending"`
	RestartSupported bool `json:"restartSupported"`
}

type RestoreFromRecordRequest struct {
	ConfirmOverwrite bool   `json:"confirmOverwrite"`
	Password         string `json:"password,omitempty"`
}

type RestorePasswordRequest struct {
	MaintenanceCommandRequest
	Password string `json:"password"`
}

type maintenanceCredential struct {
	Username     string `json:"username"`
	PasswordHash string `json:"passwordHash"`
}

type pendingRestore struct {
	ArchiveFilename string                 `json:"archiveFilename"`
	ArchiveSHA256   string                 `json:"archiveSha256,omitempty"`
	ArchiveSize     int64                  `json:"archiveSize,omitempty"`
	CreatedAt       time.Time              `json:"createdAt"`
	Manifest        Manifest               `json:"manifest"`
	MaintenanceAuth *maintenanceCredential `json:"maintenanceAuth,omitempty"`
}
