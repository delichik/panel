package backups

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"

	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
)

// maxRestoreUploadBytes caps a single restore archive upload (8 GiB).
const maxRestoreUploadBytes = 8 << 30

type Handler struct {
	service *Service
}

func NewHandler(service *Service) *Handler {
	return &Handler{service: service}
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	appID := strings.TrimSpace(r.URL.Query().Get("applicationId"))
	resp, err := h.service.ListRecords(r.Context(), kind, appID)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func (h *Handler) RunSystemBackup(w http.ResponseWriter, r *http.Request) {
	taskID, err := h.service.TriggerSystemBackupNow(r.Context())
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusAccepted, BackupRunResponse{TaskID: taskID})
}

func (h *Handler) RunApplicationsBackup(w http.ResponseWriter, r *http.Request) {
	var req BackupAppRunRequest
	if r.Body != nil && r.ContentLength != 0 {
		if !httpx.Decode(w, r, &req) {
			return
		}
	}
	taskID, err := h.service.TriggerApplicationsBackupNow(r.Context(), req.ApplicationID)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusAccepted, BackupRunResponse{TaskID: taskID})
}

func (h *Handler) Download(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	item, absPath, err := h.service.GetRecord(r.Context(), id)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	file, err := os.Open(absPath)
	if err != nil {
		httpx.Error(w, panelerr.New(http.StatusNotFound, "backup_not_found", "Backup archive file no longer exists"))
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		httpx.Error(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", item.Filename))
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, item.Filename, info.ModTime(), file)
}

func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if err := h.service.DeleteRecord(r.Context(), id); err != nil {
		httpx.Error(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) RestoreFromRecord(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var req RestoreFromRecordRequest
	if !httpx.Decode(w, r, &req) {
		return
	}
	if !req.ConfirmOverwrite {
		httpx.Error(w, panelerr.BadRequest("restore_confirmation_required", "Restore overwrite confirmation is required"))
		return
	}
	item, _, err := h.service.GetRecord(r.Context(), id)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	if item.Kind == BackupKindApplication {
		if err := h.service.RestoreApplicationBackup(r.Context(), id, req.Password); err != nil {
			httpx.Error(w, err)
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]any{"restored": true, "kind": BackupKindApplication})
		return
	}
	resp, err := h.service.SavePendingRestoreFromRecord(r.Context(), id, req.Password)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func (h *Handler) PreflightRestore(w http.ResponseWriter, r *http.Request) {
	// Support re-checking an already staged upload with a new password (JSON or multipart).
	if strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
		var req struct {
			UploadID string `json:"uploadId"`
			Password string `json:"password"`
		}
		if !httpx.Decode(w, r, &req) {
			return
		}
		stagedPath, err := h.service.ResolvePreflightUpload(req.UploadID)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		resp, err := h.service.PreflightRestore(stagedPath, req.Password)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		resp.UploadID = req.UploadID
		httpx.JSON(w, http.StatusOK, resp)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxRestoreUploadBytes)
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			httpx.Error(w, panelerr.New(http.StatusRequestEntityTooLarge, "restore_archive_too_large", "Backup archive exceeds the upload size limit"))
			return
		}
		httpx.Error(w, panelerr.BadRequest("bad_request", "Invalid multipart request"))
		return
	}

	password := r.FormValue("password")
	existingUploadID := strings.TrimSpace(r.FormValue("uploadId"))
	if existingUploadID != "" {
		stagedPath, err := h.service.ResolvePreflightUpload(existingUploadID)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		resp, err := h.service.PreflightRestore(stagedPath, password)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		resp.UploadID = existingUploadID
		httpx.JSON(w, http.StatusOK, resp)
		return
	}

	filePath, cleanup, _, ok := saveMultipartFile(w, r)
	if !ok {
		return
	}
	// Stage uploaded archive so password retry or confirm can reuse it without re-uploading.
	uploadID, stageErr := h.service.StorePreflightUpload(filePath)
	if stageErr != nil {
		cleanup()
		httpx.Error(w, stageErr)
		return
	}
	stagedPath, err := h.service.ResolvePreflightUpload(uploadID)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	resp, err := h.service.PreflightRestore(stagedPath, password)
	if err != nil {
		// Keep staged upload on password errors so the user can retry without re-uploading;
		// remove invalid/corrupted uploads immediately.
		if !isPasswordError(err) {
			h.service.DeletePreflightUpload(uploadID)
			httpx.Error(w, err)
			return
		}
		// Attach uploadId via header so frontend can retry password in-place.
		w.Header().Set("X-Restore-Upload-Id", uploadID)
		httpx.Error(w, err)
		return
	}
	resp.UploadID = uploadID
	httpx.JSON(w, http.StatusOK, resp)
}

func isPasswordError(err error) bool {
	var pe *panelerr.Error
	if errors.As(err, &pe) {
		return pe.Code == "restore_password_required" || pe.Code == "restore_password_invalid"
	}
	return false
}

func (h *Handler) ConfirmRestore(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
		var req struct {
			UploadID         string `json:"uploadId"`
			Password         string `json:"password"`
			ConfirmOverwrite bool   `json:"confirmOverwrite"`
		}
		if !httpx.Decode(w, r, &req) {
			return
		}
		if !req.ConfirmOverwrite {
			httpx.Error(w, panelerr.BadRequest("restore_confirmation_required", "Restore overwrite confirmation is required"))
			return
		}
		stagedPath, err := h.service.ResolvePreflightUpload(req.UploadID)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		resp, err := h.service.SavePendingRestore(stagedPath, req.Password)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		h.service.DeletePreflightUpload(req.UploadID)
		httpx.JSON(w, http.StatusOK, resp)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxRestoreUploadBytes)
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			httpx.Error(w, panelerr.New(http.StatusRequestEntityTooLarge, "restore_archive_too_large", "Backup archive exceeds the upload size limit"))
			return
		}
		httpx.Error(w, panelerr.BadRequest("bad_request", "Invalid multipart request"))
		return
	}
	if r.FormValue("confirmOverwrite") != "true" {
		httpx.Error(w, panelerr.BadRequest("restore_confirmation_required", "Restore overwrite confirmation is required"))
		return
	}
	if uploadID := strings.TrimSpace(r.FormValue("uploadId")); uploadID != "" {
		stagedPath, err := h.service.ResolvePreflightUpload(uploadID)
		if err != nil {
			httpx.Error(w, err)
			return
		}
		resp, err := h.service.SavePendingRestore(stagedPath, r.FormValue("password"))
		if err != nil {
			httpx.Error(w, err)
			return
		}
		h.service.DeletePreflightUpload(uploadID)
		httpx.JSON(w, http.StatusOK, resp)
		return
	}
	filePath, cleanup, password, ok := saveMultipartFile(w, r)
	if !ok {
		return
	}
	defer cleanup()
	resp, err := h.service.SavePendingRestore(filePath, password)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func saveMultipartFile(w http.ResponseWriter, r *http.Request) (string, func(), string, bool) {
	file, _, err := r.FormFile("file")
	if err != nil {
		httpx.Error(w, panelerr.BadRequest("restore_archive_required", "Backup archive is required"))
		return "", func() {}, "", false
	}
	defer file.Close()
	tmp, err := os.CreateTemp("", "panel-restore-upload-*.panel-backup")
	if err != nil {
		httpx.Error(w, err)
		return "", func() {}, "", false
	}
	path := tmp.Name()
	cleanup := func() { _ = os.Remove(path) }
	if _, err := tmp.ReadFrom(file); err != nil {
		_ = tmp.Close()
		cleanup()
		httpx.Error(w, err)
		return "", func() {}, "", false
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		httpx.Error(w, err)
		return "", func() {}, "", false
	}
	return path, cleanup, r.FormValue("password"), true
}
