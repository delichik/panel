package backups

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"

	"panel/internal/modules/settings"
	"panel/internal/modules/tasks"
	"panel/internal/platform/database/models"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/logging"
	"panel/internal/platform/maintenance"
)

const (
	TaskTypeBackupSystem    = "backup_system_run"
	TaskTypeBackupApps      = "backup_apps_run"
	TaskTypeBackupScheduled = "backup_scheduled_run"

	defaultBackupTickInterval = 30 * time.Second
	appBackupSuppressTTL      = 20 * time.Minute
)

// SettingsProvider decouples backups from concrete settings.Service.
type SettingsProvider interface {
	Runtime() settings.RuntimeSettings
	BackupPassword() (string, bool, error)
	BackupLastRun() settings.RuntimeBackupRunState
	RecordBackupLastRun(ctx context.Context, state settings.RuntimeBackupRunState) error
}

// AppBackupTarget describes one application eligible for persistent data backup.
type AppBackupTarget struct {
	ApplicationID   string
	ApplicationName string
	BackupEnabled   bool
	HasPersistent   bool
	ServerID        string
	ServerName      string
	ContainerID     string
	IsRunning       bool
}

// AppBackupProvider bridges backups to applications & containers without
// introducing import cycles.
type AppBackupProvider interface {
	ListBackupTargets(ctx context.Context) ([]AppBackupTarget, error)
	GetBackupTarget(ctx context.Context, appID string) (AppBackupTarget, error)
	StopContainerInPlace(ctx context.Context, serverID, containerID string) error
	StartContainerInPlace(ctx context.Context, serverID, containerID string) error
	StreamPersistentArchive(ctx context.Context, appID, serverID string, dst io.Writer) error
	RestorePersistentArchiveInPlace(ctx context.Context, appID, serverID string, zipBytes []byte) error
}

type backupTaskPayload struct {
	Trigger       string `json:"trigger"`
	ApplicationID string `json:"applicationId,omitempty"`
}

func (s *Service) requireBackupPassword() (string, error) {
	if s.settings == nil {
		return "", panelerr.New(http.StatusServiceUnavailable, "backup_settings_unavailable", "Backup settings are unavailable")
	}
	pw, ok, err := s.settings.BackupPassword()
	if err != nil {
		return "", err
	}
	if !ok || strings.TrimSpace(pw) == "" {
		return "", panelerr.Validation("backup_password_required", "Configure a backup encryption password before running backups")
	}
	return pw, nil
}

// RegisterTasks registers manual and scheduled backup tasks with the event executor.
func (s *Service) RegisterTasks(taskSvc *tasks.Service) {
	if taskSvc == nil {
		return
	}
	s.tasks = taskSvc
	taskSvc.MustRegister(tasks.Definition{
		Type:              TaskTypeBackupSystem,
		Summary:           "System backup",
		AllowRunNow:       false,
		AllowRetry:        true,
		DisallowCancel:    true,
		ConcurrencyPolicy: tasks.ConcurrencyGlobalExclusive,
		Execute:           s.executeSystemBackupTask,
	})
	taskSvc.MustRegister(tasks.Definition{
		Type:              TaskTypeBackupApps,
		Summary:           "Application data backup",
		AllowRunNow:       false,
		AllowRetry:        true,
		DisallowCancel:    true,
		ConcurrencyPolicy: tasks.ConcurrencyGlobalExclusive,
		Execute:           s.executeAppsBackupTask,
	})
	taskSvc.MustRegister(tasks.Definition{
		Type:              TaskTypeBackupScheduled,
		Summary:           "Scheduled backup",
		AllowRunNow:       false,
		AllowRetry:        true,
		DisallowCancel:    true,
		ConcurrencyPolicy: tasks.ConcurrencyGlobalExclusive,
		Execute:           s.executeScheduledBackupTask,
	})
}

func (s *Service) dispatchBackupTask(task tasks.Task) {
	if s.tasks == nil || strings.TrimSpace(task.ID) == "" {
		return
	}
	if task.Status == tasks.StatusRunning || s.tasks.HasRunningExecution(task.ID) {
		return
	}
	go func() {
		defer s.tasks.FinishExecution(task.ID)
		if err := tasks.NewManager(s.tasks).Run(context.Background(), task); err != nil {
			logging.From(logging.Background("backups")).Warn("backup task failed to run", zap.String("task_id", task.ID), zap.Error(err))
		}
	}()
}

func (s *Service) TriggerSystemBackupNow(ctx context.Context) (string, error) {
	if _, err := s.requireBackupPassword(); err != nil {
		return "", err
	}
	if s.tasks == nil {
		return "", panelerr.New(http.StatusServiceUnavailable, "backup_tasks_unavailable", "Task service is unavailable")
	}
	payload, _ := json.Marshal(backupTaskPayload{Trigger: BackupTriggerManual})
	t, _, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		Type:         TaskTypeBackupSystem,
		ResourceType: "system",
		ResourceID:   "system-backup",
		TriggerType:  "user",
		Summary:      "Manual system backup",
		ParamsJSON:   string(payload),
	}, tasks.Trigger{Type: "user", Manual: true})
	if err != nil {
		return "", err
	}
	s.dispatchBackupTask(t)
	return t.ID, nil
}

func (s *Service) TriggerApplicationsBackupNow(ctx context.Context, applicationID string) (string, error) {
	if _, err := s.requireBackupPassword(); err != nil {
		return "", err
	}
	if s.tasks == nil {
		return "", panelerr.New(http.StatusServiceUnavailable, "backup_tasks_unavailable", "Task service is unavailable")
	}
	appID := strings.TrimSpace(applicationID)
	if appID == "" && s.settings != nil && !s.settings.Runtime().Backup.AppsEnabled {
		return "", panelerr.Validation("backup_apps_disabled", "Application data backup is disabled in settings")
	}
	summary := "Manual application data backup"
	resourceID := "applications-backup"
	if appID != "" {
		summary = "Manual application backup: " + appID
		resourceID = appID
	}
	payload, _ := json.Marshal(backupTaskPayload{Trigger: BackupTriggerManual, ApplicationID: appID})
	t, _, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		Type:         TaskTypeBackupApps,
		ResourceType: "application",
		ResourceID:   resourceID,
		TriggerType:  "user",
		Summary:      summary,
		ParamsJSON:   string(payload),
	}, tasks.Trigger{Type: "user", Manual: true})
	if err != nil {
		return "", err
	}
	s.dispatchBackupTask(t)
	return t.ID, nil
}

// Loop owns the periodic backup scheduler goroutine.
type Loop struct {
	service *Service
	wg      sync.WaitGroup
}

func (l *Loop) Wait() {
	if l != nil {
		l.wg.Wait()
	}
}

// StartPeriodic launches the 30s ticker that triggers daily scheduled backups.
func (s *Service) StartPeriodic(ctx context.Context) *Loop {
	if s == nil || s.tasks == nil || s.settings == nil {
		return nil
	}
	loop := &Loop{service: s}
	loop.wg.Add(1)
	go func() {
		defer loop.wg.Done()
		ticker := time.NewTicker(defaultBackupTickInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				tickCtx := logging.With(ctx, logging.Context{StreamID: logging.NewStreamID(), Module: "backups"})
				if err := s.schedulerTick(tickCtx); err != nil {
					logging.From(tickCtx).Warn("scheduled backup trigger failed", zap.Error(err))
				}
			}
		}
	}()
	return loop
}

func (s *Service) schedulerTick(ctx context.Context) error {
	cfg := s.settings.Runtime().Backup
	if !cfg.SystemEnabled && !cfg.AppsEnabled {
		return nil
	}
	now := time.Now().UTC()
	hour, minute, ok := parseScheduleHHMM(cfg.ScheduleTime)
	if !ok {
		return nil
	}
	scheduledToday := time.Date(now.Year(), now.Month(), now.Day(), hour, minute, 0, 0, time.UTC)
	if now.Before(scheduledToday) {
		return nil
	}
	lastRun := s.settings.BackupLastRun()
	if !lastRun.LastAutoRunAt.IsZero() && sameUTCDay(lastRun.LastAutoRunAt.UTC(), now) {
		return nil
	}
	if _, err := s.requireBackupPassword(); err != nil {
		_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
			LastRunAt:      now,
			LastRunStatus:  "failed",
			LastAutoRunAt:  now,
			LastRunSummary: "backup_password_required",
		})
		return err
	}
	payload, _ := json.Marshal(backupTaskPayload{Trigger: BackupTriggerScheduled})
	t, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		Type:         TaskTypeBackupScheduled,
		ResourceType: "system",
		ResourceID:   "scheduled-backup",
		TriggerType:  "scheduler",
		Summary:      "Scheduled backup",
		ParamsJSON:   string(payload),
	}, tasks.Trigger{Type: "scheduler", Periodic: true})
	if err != nil {
		return err
	}
	s.dispatchBackupTask(t)
	if created {
		_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
			LastRunAt:     now,
			LastRunStatus: "running",
			LastRunTaskID: t.ID,
			LastAutoRunAt: now,
		})
	}
	return nil
}

func parseScheduleHHMM(raw string) (int, int, bool) {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) != 2 {
		return 0, 0, false
	}
	var h, m int
	if _, err := fmt.Sscanf(parts[0], "%d", &h); err != nil || h < 0 || h > 23 {
		return 0, 0, false
	}
	if _, err := fmt.Sscanf(parts[1], "%d", &m); err != nil || m < 0 || m > 59 {
		return 0, 0, false
	}
	return h, m, true
}

func sameUTCDay(a, b time.Time) bool {
	ay, am, ad := a.UTC().Date()
	by, bm, bd := b.UTC().Date()
	return ay == by && am == bm && ad == bd
}

func (s *Service) executeSystemBackupTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	if err := s.tasks.Start(ctx, task.ID); err != nil {
		return err
	}
	var payload backupTaskPayload
	_ = json.Unmarshal([]byte(task.ParamsJSON), &payload)
	trigger := payload.Trigger
	if trigger == "" {
		trigger = BackupTriggerManual
	}
	if s.settings != nil {
		_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
			LastRunAt:     time.Now().UTC(),
			LastRunStatus: "running",
			LastRunTaskID: task.ID,
		})
	}
	rec, err := s.RunSystemBackup(ctx, trigger)
	if err != nil {
		if s.settings != nil {
			_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
				LastRunAt:      time.Now().UTC(),
				LastRunStatus:  "failed",
				LastRunTaskID:  task.ID,
				LastRunSummary: err.Error(),
			})
		}
		_ = s.tasks.AppendLog(ctx, task.ID, "stderr", "System backup failed: "+err.Error())
		return s.tasks.Fail(ctx, task.ID, err)
	}
	summary := fmt.Sprintf("System backup created: %s (%d bytes)", rec.Filename, rec.SizeBytes)
	_ = s.tasks.AppendLog(ctx, task.ID, "system", summary)
	if s.settings != nil {
		_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
			LastRunAt:      time.Now().UTC(),
			LastRunStatus:  "succeeded",
			LastRunTaskID:  task.ID,
			LastRunSummary: summary,
		})
	}
	return s.tasks.Complete(ctx, task.ID, summary)
}

func (s *Service) executeAppsBackupTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	if err := s.tasks.Start(ctx, task.ID); err != nil {
		return err
	}
	var payload backupTaskPayload
	_ = json.Unmarshal([]byte(task.ParamsJSON), &payload)
	trigger := payload.Trigger
	if trigger == "" {
		trigger = BackupTriggerManual
	}
	logFn := func(stream, msg string) { _ = s.tasks.AppendLog(ctx, task.ID, stream, msg) }
	recordLastRun := func(status, summary string) {
		if s.settings != nil {
			_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
				LastRunAt:      time.Now().UTC(),
				LastRunStatus:  status,
				LastRunTaskID:  task.ID,
				LastRunSummary: summary,
			})
		}
	}
	if payload.ApplicationID != "" {
		rec, err := s.RunApplicationBackup(ctx, payload.ApplicationID, trigger)
		if err != nil {
			logFn("stderr", "Application backup failed: "+err.Error())
			recordLastRun("failed", err.Error())
			return s.tasks.Fail(ctx, task.ID, err)
		}
		summary := fmt.Sprintf("Application backup created: %s (%d bytes)", rec.Filename, rec.SizeBytes)
		logFn("system", summary)
		recordLastRun("succeeded", summary)
		return s.tasks.Complete(ctx, task.ID, summary)
	}
	succeeded, failed, failures, err := s.RunEnabledApplicationsBackup(ctx, trigger, logFn)
	if err != nil {
		logFn("stderr", "Application backup failed: "+err.Error())
		recordLastRun("failed", err.Error())
		return s.tasks.Fail(ctx, task.ID, err)
	}
	if failed > 0 {
		errSummary := fmt.Sprintf("Application backup: %d succeeded, %d failed (%s)", succeeded, failed, strings.Join(failures, "; "))
		logFn("stderr", errSummary)
		recordLastRun("failed", errSummary)
		return s.tasks.Fail(ctx, task.ID, errors.New(errSummary))
	}
	// Do not include the word "failed" in success summaries: tasks.AppendLog
	// classifies any line containing " failed" as error level and marks had_error=1.
	summary := fmt.Sprintf("Application backup completed: %d succeeded", succeeded)
	if succeeded == 0 {
		summary = "No eligible applications found (enable backup on applications with persistent data)"
	}
	logFn("system", summary)
	recordLastRun("succeeded", summary)
	return s.tasks.Complete(ctx, task.ID, summary)
}

func (s *Service) executeScheduledBackupTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	if err := s.tasks.Start(ctx, task.ID); err != nil {
		return err
	}
	logFn := func(stream, msg string) { _ = s.tasks.AppendLog(ctx, task.ID, stream, msg) }
	cfg := s.settings.Runtime().Backup
	var errs []string
	var parts []string
	if cfg.SystemEnabled {
		rec, err := s.RunSystemBackup(ctx, BackupTriggerScheduled)
		if err != nil {
			logFn("stderr", "Scheduled system backup failed: "+err.Error())
			errs = append(errs, "system: "+err.Error())
		} else {
			logFn("system", fmt.Sprintf("Scheduled system backup created: %s", rec.Filename))
			parts = append(parts, "system: ok")
		}
	}
	if cfg.AppsEnabled {
		okCount, failCount, failures, err := s.RunEnabledApplicationsBackup(ctx, BackupTriggerScheduled, logFn)
		if err != nil {
			logFn("stderr", "Scheduled application backup failed: "+err.Error())
			errs = append(errs, "apps: "+err.Error())
		} else if failCount > 0 {
			parts = append(parts, fmt.Sprintf("apps: %d ok, %d failed", okCount, failCount))
			errs = append(errs, "apps: "+strings.Join(failures, "; "))
		} else {
			parts = append(parts, fmt.Sprintf("apps: %d ok", okCount))
		}
	}
	summary := strings.Join(parts, "; ")
	status := "succeeded"
	if len(errs) > 0 {
		status = "failed"
		summary = strings.Join(append(parts, errs...), "; ")
	}
	if s.settings != nil {
		_ = s.settings.RecordBackupLastRun(ctx, settings.RuntimeBackupRunState{
			LastRunAt:      time.Now().UTC(),
			LastRunStatus:  status,
			LastRunTaskID:  task.ID,
			LastRunSummary: summary,
		})
	}
	if len(errs) > 0 {
		return s.tasks.Fail(ctx, task.ID, errors.New(strings.Join(errs, "; ")))
	}
	return s.tasks.Complete(ctx, task.ID, summary)
}

// RunSystemBackup performs an online hot snapshot of SQLite databases via
// VACUUM INTO, packages dataRoot (excluding backups/ and tmp/), encrypts with
// the configured backup password, and atomically publishes into <dataRoot>/backups/system/.
func (s *Service) RunSystemBackup(ctx context.Context, trigger string) (BackupRecordItem, error) {
	password, err := s.requireBackupPassword()
	if err != nil {
		return BackupRecordItem{}, err
	}
	bcfg := settings.RuntimeBackupSettings{RetentionCount: settings.DefaultBackupRetentionCount}
	if s.settings != nil {
		bcfg = s.settings.Runtime().Backup
	}

	tmpBase := TempBackupsDir(s.cfg.DataRoot)
	if err := os.MkdirAll(tmpBase, 0o700); err != nil {
		return BackupRecordItem{}, err
	}
	workDir, err := os.MkdirTemp(tmpBase, "sys-work-*")
	if err != nil {
		return BackupRecordItem{}, err
	}
	defer os.RemoveAll(workDir)

	snapCfg := s.cfg
	snapCfg.ExcludeLogs = !bcfg.IncludeLogs
	snapCfg.AppDatabase = ""
	snapCfg.LogDatabase = ""
	snapCfg.CoordinationDatabase = ""
	snapCfg.MetricsDatabase = ""
	snapCfg.SecurityDatabase = ""

	snapshotDB := func(srcPath, name string) (string, error) {
		if strings.TrimSpace(srcPath) == "" {
			return "", nil
		}
		if _, err := os.Stat(srcPath); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return "", nil
			}
			return "", err
		}
		dst := filepath.Join(workDir, name)
		if err := snapshotSQLiteDatabase(ctx, srcPath, dst); err != nil {
			return "", err
		}
		return dst, nil
	}

	if snapCfg.AppDatabase, err = snapshotDB(s.cfg.AppDatabase, "app.db"); err != nil {
		return BackupRecordItem{}, fmt.Errorf("snapshot app database: %w", err)
	}
	if snapCfg.SecurityDatabase, err = snapshotDB(s.cfg.SecurityDatabase, "security.db"); err != nil {
		return BackupRecordItem{}, fmt.Errorf("snapshot security database: %w", err)
	}
	if snapCfg.CoordinationDatabase, err = snapshotDB(s.cfg.CoordinationDatabase, "coordination.db"); err != nil {
		return BackupRecordItem{}, fmt.Errorf("snapshot coordination database: %w", err)
	}
	if bcfg.IncludeLogs {
		if snapCfg.LogDatabase, err = snapshotDB(s.cfg.LogDatabase, "log.db"); err != nil {
			return BackupRecordItem{}, fmt.Errorf("snapshot log database: %w", err)
		}
	}
	if bcfg.IncludeMetrics {
		if snapCfg.MetricsDatabase, err = snapshotDB(s.cfg.MetricsDatabase, "metrics.db"); err != nil {
			return BackupRecordItem{}, fmt.Errorf("snapshot metrics database: %w", err)
		}
	}

	plainZip := filepath.Join(workDir, "plain.zip")
	manifest, err := buildArchiveToFile(snapCfg, plainZip, true)
	if err != nil {
		return BackupRecordItem{}, err
	}
	encPath := filepath.Join(workDir, "encrypted.panel-backup")
	if err := encryptFile(plainZip, encPath, password); err != nil {
		return BackupRecordItem{}, err
	}
	_ = os.Remove(plainZip)

	now := time.Now().UTC()
	id := randomHexID(12)
	shortID := id[:8]
	filename := fmt.Sprintf("system-%s-%s.panel-backup", now.Format("20060102-150405"), shortID)
	relPath := filepath.ToSlash(filepath.Join("system", filename))

	sizeBytes, sum, err := publishArchiveToRepository(s.cfg.DataRoot, encPath, relPath)
	if err != nil {
		return BackupRecordItem{}, err
	}
	rec := models.BackupRecord{
		ID:            id,
		Kind:          BackupKindSystem,
		Filename:      filename,
		RelativePath:  relPath,
		SizeBytes:     sizeBytes,
		SHA256:        sum,
		PanelVersion:  manifest.PanelVersion,
		FormatVersion: manifest.FormatVersion,
		Encrypted:     true,
		IncludesJSON:  manifest.Includes,
		FileCount:     len(manifest.Files),
		Trigger:       trigger,
		CreatedAt:     now,
	}
	if err := s.saveRecord(ctx, rec); err != nil {
		return BackupRecordItem{}, err
	}
	_ = s.applyRetention(ctx, BackupKindSystem, "", bcfg.RetentionCount)
	return toBackupRecordItem(rec), nil
}

// RunEnabledApplicationsBackup backs up persistent data for all applications
// that have BackupEnabled=true and a persistent mount.
func (s *Service) RunEnabledApplicationsBackup(ctx context.Context, trigger string, logFn func(stream, msg string)) (int, int, []string, error) {
	if _, err := s.requireBackupPassword(); err != nil {
		return 0, 0, nil, err
	}
	if s.apps == nil {
		return 0, 0, nil, panelerr.New(http.StatusServiceUnavailable, "backup_apps_unavailable", "Application backup provider is unavailable")
	}
	targets, err := s.apps.ListBackupTargets(ctx)
	if err != nil {
		return 0, 0, nil, err
	}
	var succeeded, failed int
	var failures []string
	for _, target := range targets {
		if !target.BackupEnabled {
			continue
		}
		if !target.HasPersistent {
			if logFn != nil {
				logFn("system", fmt.Sprintf("Skipping application %s: no persistent data mount configured", target.ApplicationName))
			}
			continue
		}
		if logFn != nil {
			logFn("system", fmt.Sprintf("Backing up application %s (server=%s)", target.ApplicationName, target.ServerID))
		}
		rec, err := s.backupSingleTarget(ctx, target, trigger)
		if err != nil {
			failed++
			failures = append(failures, fmt.Sprintf("%s: %v", target.ApplicationName, err))
			if logFn != nil {
				logFn("stderr", fmt.Sprintf("Application %s backup failed: %v", target.ApplicationName, err))
			}
			continue
		}
		succeeded++
		if logFn != nil {
			logFn("system", fmt.Sprintf("Application %s backup created: %s (%d bytes)", target.ApplicationName, rec.Filename, rec.SizeBytes))
		}
	}
	return succeeded, failed, failures, nil
}

// RunApplicationBackup backs up one specific application's persistent data.
func (s *Service) RunApplicationBackup(ctx context.Context, appID, trigger string) (BackupRecordItem, error) {
	if _, err := s.requireBackupPassword(); err != nil {
		return BackupRecordItem{}, err
	}
	if s.apps == nil {
		return BackupRecordItem{}, panelerr.New(http.StatusServiceUnavailable, "backup_apps_unavailable", "Application backup provider is unavailable")
	}
	target, err := s.apps.GetBackupTarget(ctx, appID)
	if err != nil {
		return BackupRecordItem{}, err
	}
	if !target.HasPersistent {
		return BackupRecordItem{}, panelerr.Validation("application_no_persistent_data", "Application does not have a persistent data mount")
	}
	return s.backupSingleTarget(ctx, target, trigger)
}

func (s *Service) backupSingleTarget(ctx context.Context, target AppBackupTarget, trigger string) (BackupRecordItem, error) {
	password, err := s.requireBackupPassword()
	if err != nil {
		return BackupRecordItem{}, err
	}
	if strings.TrimSpace(target.ServerID) == "" {
		return BackupRecordItem{}, panelerr.Validation("application_backup_target_missing", "No target server found for application persistent data")
	}
	bcfg := settings.RuntimeBackupSettings{RetentionCount: settings.DefaultBackupRetentionCount}
	if s.settings != nil {
		bcfg = s.settings.Runtime().Backup
	}

	tmpBase := TempBackupsDir(s.cfg.DataRoot)
	if err := os.MkdirAll(tmpBase, 0o700); err != nil {
		return BackupRecordItem{}, err
	}
	workDir, err := os.MkdirTemp(tmpBase, "app-work-*")
	if err != nil {
		return BackupRecordItem{}, err
	}
	defer os.RemoveAll(workDir)

	// Acquire an in-memory reconcile suppression lease before stopping the
	// container so neither agent container_change events nor periodic
	// reconciliation trigger a redeployment.
	releaseLease := maintenance.AcquireReconcileSuppress(target.ApplicationID, target.ServerID, appBackupSuppressTTL)
	defer releaseLease()

	wasRunning := target.IsRunning && strings.TrimSpace(target.ContainerID) != ""
	if wasRunning {
		if err := s.apps.StopContainerInPlace(ctx, target.ServerID, target.ContainerID); err != nil {
			return BackupRecordItem{}, fmt.Errorf("stop application container before backup: %w", err)
		}
		defer func() {
			startCtx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			if startErr := s.apps.StartContainerInPlace(startCtx, target.ServerID, target.ContainerID); startErr != nil {
				logging.From(logging.Background("backups")).Error("failed to restart application container after backup",
					zap.String("application_id", target.ApplicationID),
					zap.String("server_id", target.ServerID),
					zap.String("container_id", target.ContainerID),
					zap.Error(startErr))
			}
		}()
	}

	rawZipPath := filepath.Join(workDir, "persistent.zip")
	rawZipFile, err := os.OpenFile(rawZipPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return BackupRecordItem{}, err
	}
	streamErr := s.apps.StreamPersistentArchive(ctx, target.ApplicationID, target.ServerID, rawZipFile)
	closeErr := rawZipFile.Close()
	if streamErr != nil {
		return BackupRecordItem{}, fmt.Errorf("stream application persistent data: %w", streamErr)
	}
	if closeErr != nil {
		return BackupRecordItem{}, closeErr
	}

	encPath := filepath.Join(workDir, "encrypted.app-backup")
	manifest, err := buildApplicationBackupToFile(rawZipPath, AppBackupMeta{
		PanelVersion:    s.cfg.PanelVersion,
		ApplicationID:   target.ApplicationID,
		ApplicationName: target.ApplicationName,
		ServerID:        target.ServerID,
	}, encPath, password)
	if err != nil {
		return BackupRecordItem{}, err
	}
	_ = os.Remove(rawZipPath)

	now := time.Now().UTC()
	id := randomHexID(12)
	shortID := id[:8]
	slug := sanitizeSlug(target.ApplicationName)
	appFolder := slug + "-" + shortToken(target.ApplicationID, 8)
	filename := fmt.Sprintf("%s-%s-%s.app-backup", slug, now.Format("20060102-150405"), shortID)
	relPath := filepath.ToSlash(filepath.Join("apps", appFolder, filename))

	sizeBytes, sum, err := publishArchiveToRepository(s.cfg.DataRoot, encPath, relPath)
	if err != nil {
		return BackupRecordItem{}, err
	}
	rec := models.BackupRecord{
		ID:              id,
		Kind:            BackupKindApplication,
		ApplicationID:   target.ApplicationID,
		ApplicationName: target.ApplicationName,
		ServerID:        target.ServerID,
		ServerName:      target.ServerName,
		Filename:        filename,
		RelativePath:    relPath,
		SizeBytes:       sizeBytes,
		SHA256:          sum,
		PanelVersion:    manifest.PanelVersion,
		FormatVersion:   manifest.FormatVersion,
		Encrypted:       true,
		IncludesJSON:    manifest.Includes,
		FileCount:       len(manifest.Files),
		Trigger:         trigger,
		CreatedAt:       now,
	}
	if err := s.saveRecord(ctx, rec); err != nil {
		return BackupRecordItem{}, err
	}
	_ = s.applyRetention(ctx, BackupKindApplication, target.ApplicationID, bcfg.RetentionCount)
	return toBackupRecordItem(rec), nil
}

// RestoreApplicationBackup restores an application's persistent directory from
// a stored .app-backup archive by stopping the container in-place, replacing
// persistent data, and starting the container back without redeployment.
func (s *Service) RestoreApplicationBackup(ctx context.Context, recordID, password string) error {
	if s.apps == nil {
		return panelerr.New(http.StatusServiceUnavailable, "backup_apps_unavailable", "Application backup provider is unavailable")
	}
	item, absPath, err := s.GetRecord(ctx, recordID)
	if err != nil {
		return err
	}
	if item.Kind != BackupKindApplication {
		return panelerr.Validation("backup_kind_mismatch", "Selected backup is not an application persistent data archive")
	}
	pw := strings.TrimSpace(password)
	if pw == "" && s.settings != nil {
		if configured, ok, _ := s.settings.BackupPassword(); ok {
			pw = configured
		}
	}
	tmpZip, err := os.CreateTemp(TempBackupsDir(s.cfg.DataRoot), "app-restore-*.zip")
	if err != nil {
		_ = os.MkdirAll(TempBackupsDir(s.cfg.DataRoot), 0o700)
		tmpZip, err = os.CreateTemp(TempBackupsDir(s.cfg.DataRoot), "app-restore-*.zip")
		if err != nil {
			return err
		}
	}
	tmpZipPath := tmpZip.Name()
	_ = tmpZip.Close()
	defer os.Remove(tmpZipPath)

	manifest, err := extractApplicationZipFromBackup(absPath, pw, tmpZipPath)
	if err != nil {
		return mapArchiveError(err)
	}
	appID := item.ApplicationID
	if appID == "" {
		appID = manifest.ApplicationID
	}
	target, err := s.apps.GetBackupTarget(ctx, appID)
	if err != nil {
		return err
	}
	serverID := target.ServerID
	if serverID == "" {
		serverID = item.ServerID
	}
	if serverID == "" {
		return panelerr.Validation("application_backup_target_missing", "No target server found for application persistent data")
	}

	zipBytes, err := os.ReadFile(tmpZipPath)
	if err != nil {
		return err
	}

	releaseLease := maintenance.AcquireReconcileSuppress(target.ApplicationID, serverID, appBackupSuppressTTL)
	defer releaseLease()

	wasRunning := target.IsRunning && strings.TrimSpace(target.ContainerID) != ""
	if wasRunning {
		if err := s.apps.StopContainerInPlace(ctx, serverID, target.ContainerID); err != nil {
			return fmt.Errorf("stop application container before restore: %w", err)
		}
		defer func() {
			startCtx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			_ = s.apps.StartContainerInPlace(startCtx, serverID, target.ContainerID)
		}()
	}

	return s.apps.RestorePersistentArchiveInPlace(ctx, target.ApplicationID, serverID, zipBytes)
}

func snapshotSQLiteDatabase(ctx context.Context, srcPath, dstPath string) error {
	_ = os.Remove(dstPath)
	db, err := sql.Open("sqlite", srcPath)
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	// Compact the live database in place before snapshotting. Best effort: a
	// busy writer or timeout must not fail the backup, VACUUM INTO below still
	// yields a consistent snapshot.
	vacuumCtx, cancelVacuum := context.WithTimeout(ctx, 30*time.Second)
	_, _ = db.ExecContext(vacuumCtx, `PRAGMA wal_checkpoint(TRUNCATE)`)
	_, _ = db.ExecContext(vacuumCtx, `VACUUM`)
	cancelVacuum()
	escaped := strings.ReplaceAll(dstPath, "'", "''")
	if _, err := db.ExecContext(ctx, fmt.Sprintf("VACUUM INTO '%s'", escaped)); err != nil {
		return err
	}
	return nil
}
