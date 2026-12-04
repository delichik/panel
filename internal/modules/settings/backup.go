package settings

import (
	"context"
	"crypto/subtle"
	"net/http"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	panelerr "panel/internal/platform/errors"
	secretstore "panel/internal/platform/secrets"
)

const (
	RuntimeSettingBackupSystemEnabled      = "backup.systemEnabled"
	RuntimeSettingBackupAppsEnabled        = "backup.appsEnabled"
	RuntimeSettingBackupScheduleTime       = "backup.scheduleTime"
	RuntimeSettingBackupRetentionCount     = "backup.retentionCount"
	RuntimeSettingBackupIncludeMetrics     = "backup.includeMetrics"
	RuntimeSettingBackupIncludeLogs        = "backup.includeLogs"
	RuntimeSettingBackupPasswordCiphertext = "backup.passwordCiphertext"
	RuntimeSettingBackupWebDAVEnabled      = "backup.webdavEnabled"
	RuntimeSettingBackupWebDAVUsername     = "backup.webdavUsername"
	RuntimeSettingBackupWebDAVPasswordHash = "backup.webdavPasswordHash"
	RuntimeSettingBackupLastRunAt          = "backup.lastRunAt"
	RuntimeSettingBackupLastRunStatus      = "backup.lastRunStatus"
	RuntimeSettingBackupLastRunTaskID      = "backup.lastRunTaskId"
	RuntimeSettingBackupLastAutoRunAt      = "backup.lastAutoRunAt"
	RuntimeSettingBackupLastRunSummary     = "backup.lastRunSummary"

	DefaultBackupScheduleTime   = "03:00"
	DefaultBackupRetentionCount = 7
	DefaultBackupWebDAVUsername = "backup"
	MinBackupRetentionCount     = 1
	MaxBackupRetentionCount     = 365

	backupSecretAssetID   = "runtime-backup"
	backupSecretAssetType = "backup_settings"
	backupSecretField     = "password"
)

// RuntimeBackupSettings 是设置页「备份」分区配置与只读运行态。
// 密码密文与 WebDAV 密码哈希绝不通过 JSON 暴露，只返回 *Configured 布尔标记。
type RuntimeBackupSettings struct {
	SystemEnabled            bool   `json:"systemEnabled"`
	AppsEnabled              bool   `json:"appsEnabled"`
	ScheduleTime             string `json:"scheduleTime"`
	RetentionCount           int    `json:"retentionCount"`
	IncludeMetrics           bool   `json:"includeMetrics"`
	IncludeLogs              bool   `json:"includeLogs"`
	PasswordConfigured       bool   `json:"passwordConfigured"`
	WebDAVEnabled            bool   `json:"webdavEnabled"`
	WebDAVUsername           string `json:"webdavUsername"`
	WebDAVPasswordConfigured bool   `json:"webdavPasswordConfigured"`
	LastRunAt                string `json:"lastRunAt,omitempty"`
	LastRunStatus            string `json:"lastRunStatus,omitempty"`
	LastRunTaskID            string `json:"lastRunTaskId,omitempty"`
	LastAutoRunAt            string `json:"lastAutoRunAt,omitempty"`
	LastRunSummary           string `json:"lastRunSummary,omitempty"`
}

// RuntimeBackupUpdate 是 PUT /api/v1/settings/runtime/backups 的写入负载。
// 指针字段语义：nil 表示保留现值，非 nil 表示更新。
type RuntimeBackupUpdate struct {
	SystemEnabled  *bool   `json:"systemEnabled"`
	AppsEnabled    *bool   `json:"appsEnabled"`
	ScheduleTime   *string `json:"scheduleTime"`
	RetentionCount *int    `json:"retentionCount"`
	IncludeMetrics *bool   `json:"includeMetrics"`
	IncludeLogs    *bool   `json:"includeLogs"`
	Password       *string `json:"password,omitempty"`
	WebDAVEnabled  *bool   `json:"webdavEnabled"`
	WebDAVUsername *string `json:"webdavUsername"`
	WebDAVPassword *string `json:"webdavPassword,omitempty"`
}

type RuntimeBackupRunState struct {
	LastRunAt      time.Time
	LastRunStatus  string
	LastRunTaskID  string
	LastAutoRunAt  time.Time
	LastRunSummary string
}

func defaultBackupSettings() RuntimeBackupSettings {
	return RuntimeBackupSettings{
		SystemEnabled:  false,
		AppsEnabled:    false,
		ScheduleTime:   DefaultBackupScheduleTime,
		RetentionCount: DefaultBackupRetentionCount,
		IncludeMetrics: false,
		IncludeLogs:    false,
		WebDAVEnabled:  false,
		WebDAVUsername: DefaultBackupWebDAVUsername,
	}
}

func WithSecretStore(store *secretstore.Store) Option {
	return func(s *Service) { s.secretStore = store }
}

func (s *Service) SetSecretStore(store *secretstore.Store) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.secretStore = store
}

func (s *Service) SetBackupRetentionHook(hook func(context.Context, int)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.backupRetentionHook = hook
}

func validateBackupSettings(b RuntimeBackupSettings) error {
	if !autoUpdateScheduleTimePattern.MatchString(strings.TrimSpace(b.ScheduleTime)) {
		return panelerr.Validation("invalid_backup_schedule_time", "Backup schedule time must use HH:MM (00:00-23:59)")
	}
	if b.RetentionCount < MinBackupRetentionCount || b.RetentionCount > MaxBackupRetentionCount {
		return panelerr.Validation("invalid_backup_retention_count", "Backup retention count must be between 1 and 365")
	}
	if b.WebDAVEnabled {
		if strings.TrimSpace(b.WebDAVUsername) == "" {
			return panelerr.Validation("invalid_backup_webdav_username", "WebDAV username is required when WebDAV is enabled")
		}
		if !b.WebDAVPasswordConfigured {
			return panelerr.Validation("backup_webdav_password_required", "WebDAV password must be configured before enabling WebDAV")
		}
	}
	return nil
}

// UpdateBackup 写入备份分区配置（PUT /api/v1/settings/runtime/backups）。
func (s *Service) UpdateBackup(ctx context.Context, input RuntimeBackupUpdate) (RuntimeSettings, error) {
	s.mu.RLock()
	current := s.rt
	passwordCiphertext := s.backupPasswordCiphertext
	webdavPasswordHash := s.backupWebDAVPasswordHash
	store := s.secretStore
	s.mu.RUnlock()

	next := current.Backup
	values := map[string]string{}

	if input.SystemEnabled != nil {
		next.SystemEnabled = *input.SystemEnabled
	}
	if input.AppsEnabled != nil {
		next.AppsEnabled = *input.AppsEnabled
	}
	if input.ScheduleTime != nil {
		if trimmed := strings.TrimSpace(*input.ScheduleTime); trimmed != "" {
			next.ScheduleTime = trimmed
		}
	}
	if input.RetentionCount != nil {
		next.RetentionCount = *input.RetentionCount
	}
	if input.IncludeMetrics != nil {
		next.IncludeMetrics = *input.IncludeMetrics
	}
	if input.IncludeLogs != nil {
		next.IncludeLogs = *input.IncludeLogs
	}
	if input.WebDAVEnabled != nil {
		next.WebDAVEnabled = *input.WebDAVEnabled
	}
	if input.WebDAVUsername != nil {
		next.WebDAVUsername = strings.TrimSpace(*input.WebDAVUsername)
	}

	if input.Password != nil {
		pw := *input.Password
		if strings.TrimSpace(pw) != "" {
			if len(pw) < 6 {
				return RuntimeSettings{}, panelerr.Validation("invalid_backup_password", "Backup encryption password must be at least 6 characters")
			}
			if store == nil {
				return RuntimeSettings{}, panelerr.New(http.StatusInternalServerError, "backup_secret_store_unavailable", "Secret store is unavailable")
			}
			wrapped, err := store.Encrypt(backupSecretAssetID, backupSecretAssetType, backupSecretField, []byte(pw))
			if err != nil {
				return RuntimeSettings{}, err
			}
			passwordCiphertext = wrapped
			next.PasswordConfigured = true
			values[RuntimeSettingBackupPasswordCiphertext] = wrapped
		}
	}

	if input.WebDAVPassword != nil {
		pw := *input.WebDAVPassword
		if strings.TrimSpace(pw) != "" {
			if len(pw) < 8 {
				return RuntimeSettings{}, panelerr.Validation("invalid_backup_webdav_password", "WebDAV password must be at least 8 characters")
			}
			hashed, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost)
			if err != nil {
				return RuntimeSettings{}, err
			}
			webdavPasswordHash = string(hashed)
			next.WebDAVPasswordConfigured = true
			values[RuntimeSettingBackupWebDAVPasswordHash] = webdavPasswordHash
		}
	}

	if err := validateBackupSettings(next); err != nil {
		return RuntimeSettings{}, err
	}

	values[RuntimeSettingBackupSystemEnabled] = strconv.FormatBool(next.SystemEnabled)
	values[RuntimeSettingBackupAppsEnabled] = strconv.FormatBool(next.AppsEnabled)
	values[RuntimeSettingBackupScheduleTime] = next.ScheduleTime
	values[RuntimeSettingBackupRetentionCount] = strconv.Itoa(next.RetentionCount)
	values[RuntimeSettingBackupIncludeMetrics] = strconv.FormatBool(next.IncludeMetrics)
	values[RuntimeSettingBackupIncludeLogs] = strconv.FormatBool(next.IncludeLogs)
	values[RuntimeSettingBackupWebDAVEnabled] = strconv.FormatBool(next.WebDAVEnabled)
	values[RuntimeSettingBackupWebDAVUsername] = next.WebDAVUsername

	if err := s.saveValues(ctx, values); err != nil {
		return RuntimeSettings{}, err
	}

	s.mu.Lock()
	s.rt.Backup = next
	s.backupPasswordCiphertext = passwordCiphertext
	s.backupWebDAVPasswordHash = webdavPasswordHash
	hook := s.backupRetentionHook
	out := s.rt
	s.mu.Unlock()
	if hook != nil && input.RetentionCount != nil {
		hook(ctx, next.RetentionCount)
	}
	return out, nil
}

// BackupPassword 解密并返回已配置的统一备份密码。未配置时返回 ("", false, nil)。
func (s *Service) BackupPassword() (string, bool, error) {
	s.mu.RLock()
	wrapped := strings.TrimSpace(s.backupPasswordCiphertext)
	store := s.secretStore
	s.mu.RUnlock()
	if wrapped == "" {
		return "", false, nil
	}
	if store == nil {
		return "", false, panelerr.New(http.StatusInternalServerError, "backup_secret_store_unavailable", "Secret store is unavailable")
	}
	plain, err := store.Decrypt(backupSecretAssetID, backupSecretAssetType, backupSecretField, wrapped)
	if err != nil {
		return "", false, err
	}
	if len(plain) == 0 {
		return "", false, nil
	}
	return string(plain), true, nil
}

// VerifyWebDAVCredentials 校验 WebDAV Basic Auth 凭据。
func (s *Service) VerifyWebDAVCredentials(username, password string) bool {
	s.mu.RLock()
	enabled := s.rt.Backup.WebDAVEnabled
	expectedUser := strings.TrimSpace(s.rt.Backup.WebDAVUsername)
	hash := strings.TrimSpace(s.backupWebDAVPasswordHash)
	s.mu.RUnlock()
	if !enabled || expectedUser == "" || hash == "" {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(username), []byte(expectedUser)) != 1 {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

func (s *Service) BackupLastRun() RuntimeBackupRunState {
	rt := s.Runtime().Backup
	state := RuntimeBackupRunState{
		LastRunStatus:  rt.LastRunStatus,
		LastRunTaskID:  rt.LastRunTaskID,
		LastRunSummary: rt.LastRunSummary,
	}
	if parsed, err := time.Parse(time.RFC3339Nano, rt.LastRunAt); err == nil {
		state.LastRunAt = parsed
	}
	if parsed, err := time.Parse(time.RFC3339Nano, rt.LastAutoRunAt); err == nil {
		state.LastAutoRunAt = parsed
	}
	return state
}

func (s *Service) RecordBackupLastRun(ctx context.Context, state RuntimeBackupRunState) error {
	at := state.LastRunAt
	if at.IsZero() {
		at = time.Now()
	}
	summary := strings.TrimSpace(state.LastRunSummary)
	values := map[string]string{
		RuntimeSettingBackupLastRunAt:     at.UTC().Format(time.RFC3339Nano),
		RuntimeSettingBackupLastRunStatus: strings.TrimSpace(state.LastRunStatus),
		RuntimeSettingBackupLastRunTaskID: strings.TrimSpace(state.LastRunTaskID),
	}
	if summary != "" {
		values[RuntimeSettingBackupLastRunSummary] = summary
	}
	if !state.LastAutoRunAt.IsZero() {
		values[RuntimeSettingBackupLastAutoRunAt] = state.LastAutoRunAt.UTC().Format(time.RFC3339Nano)
	}
	if err := s.saveValues(ctx, values); err != nil {
		return err
	}
	s.mu.Lock()
	s.rt.Backup.LastRunAt = values[RuntimeSettingBackupLastRunAt]
	s.rt.Backup.LastRunStatus = values[RuntimeSettingBackupLastRunStatus]
	s.rt.Backup.LastRunTaskID = values[RuntimeSettingBackupLastRunTaskID]
	if summary != "" {
		s.rt.Backup.LastRunSummary = summary
	}
	if !state.LastAutoRunAt.IsZero() {
		s.rt.Backup.LastAutoRunAt = values[RuntimeSettingBackupLastAutoRunAt]
	}
	s.mu.Unlock()
	return nil
}
