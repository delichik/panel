package backups

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"panel/internal/modules/tasks"
	panelerr "panel/internal/platform/errors"
)

var (
	errPasswordRequired   = errors.New("backup password required")
	errPasswordInvalid    = errors.New("backup password invalid")
	errArchiveInvalid     = errors.New("backup archive invalid")
	errArchiveUnsupported = errors.New("backup archive version unsupported")
)

type Service struct {
	cfg       ArchiveConfig
	restarter Restarter
	db        *sql.DB
	settings  SettingsProvider
	apps      AppBackupProvider
	tasks     *tasks.Service
}

type Option func(*Service)

func WithRestarter(restarter Restarter) Option {
	return func(s *Service) { s.restarter = restarter }
}

func WithDB(db *sql.DB) Option {
	return func(s *Service) { s.db = db }
}

func WithSettings(provider SettingsProvider) Option {
	return func(s *Service) { s.settings = provider }
}

func WithAppProvider(provider AppBackupProvider) Option {
	return func(s *Service) { s.apps = provider }
}

func WithTasks(taskSvc *tasks.Service) Option {
	return func(s *Service) { s.tasks = taskSvc }
}

func NewService(cfg ArchiveConfig, opts ...Option) *Service {
	s := &Service{cfg: cfg, restarter: NewPanelInitRestarter(cfg.DataRoot)}
	for _, opt := range opts {
		opt(s)
	}
	if s.restarter == nil {
		s.restarter = noopRestarter{}
	}
	return s
}

func (s *Service) PreflightRestore(filePath, password string) (RestorePreflightResponse, error) {
	manifest, encrypted, err := readManifestFromFile(filePath, password)
	if err != nil {
		return RestorePreflightResponse{}, mapArchiveError(err)
	}
	if manifest.Kind != "" && manifest.Kind != BackupKindSystem {
		return RestorePreflightResponse{}, mapArchiveError(errArchiveUnsupported)
	}
	manifest.Encrypted = encrypted
	return RestorePreflightResponse{
		Manifest:         manifest,
		Encrypted:        encrypted,
		PasswordRequired: encrypted,
	}, nil
}

func (s *Service) SavePendingRestore(archivePath, password string) (RestoreConfirmResponse, error) {
	manifest, encrypted, err := readManifestFromFile(archivePath, password)
	if err != nil {
		return RestoreConfirmResponse{}, mapArchiveError(err)
	}
	if manifest.Kind != "" && manifest.Kind != BackupKindSystem {
		return RestoreConfirmResponse{}, mapArchiveError(errArchiveUnsupported)
	}
	manifest.Encrypted = encrypted
	credential, err := readMaintenanceCredential(context.Background(), s.cfg.AppDatabase)
	if err != nil {
		return RestoreConfirmResponse{}, err
	}
	archiveSHA, archiveSize, err := fileSHA256AndSize(archivePath)
	if err != nil {
		return RestoreConfirmResponse{}, err
	}
	archiveName := "backup.panel-backup"
	marker := pendingRestore{
		ArchiveFilename: archiveName,
		ArchiveSHA256:   archiveSHA,
		ArchiveSize:     archiveSize,
		CreatedAt:       time.Now().UTC(),
		Manifest:        manifest,
		MaintenanceAuth: &credential,
	}
	markerBytes, err := json.MarshalIndent(marker, "", "  ")
	if err != nil {
		return RestoreConfirmResponse{}, err
	}
	if err := publishPendingRestoreFromFile(s.cfg.DataRoot, archiveName, archivePath, archiveSHA, archiveSize, markerBytes, nil); err != nil {
		return RestoreConfirmResponse{}, err
	}
	restartSupported := s.restarter.Supported()
	if restartSupported {
		s.restarter.RestartSoon(MaintenanceModeRestore)
	}
	return RestoreConfirmResponse{Pending: true, RestartSupported: restartSupported}, nil
}

func (s *Service) SavePendingRestoreFromRecord(ctx context.Context, recordID, password string) (RestoreConfirmResponse, error) {
	item, absPath, err := s.GetRecord(ctx, recordID)
	if err != nil {
		return RestoreConfirmResponse{}, err
	}
	if item.Kind != BackupKindSystem {
		return RestoreConfirmResponse{}, panelerr.Validation("backup_kind_mismatch", "Selected backup is not a system backup archive")
	}
	pw := strings.TrimSpace(password)
	if pw == "" && s.settings != nil {
		if configured, ok, _ := s.settings.BackupPassword(); ok {
			pw = configured
		}
	}
	return s.SavePendingRestore(absPath, pw)
}

func pendingDir(dataRoot string) string {
	return filepath.Join(dataRoot, "tmp", "restore-pending")
}

func mapArchiveError(err error) error {
	switch {
	case errors.Is(err, errPasswordRequired):
		return panelerr.BadRequest("restore_password_required", "Backup password is required")
	case errors.Is(err, errPasswordInvalid):
		return panelerr.BadRequest("restore_password_invalid", "Backup password is invalid")
	case errors.Is(err, errArchiveUnsupported):
		return panelerr.BadRequest("restore_compatibility_failed", "Backup archive version or type is unsupported")
	default:
		return panelerr.BadRequest("restore_archive_invalid", "Backup archive is invalid")
	}
}
