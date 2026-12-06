package backups

import "net/http"

func (h *Handler) RegisterRoutes(mux *http.ServeMux, authenticated func(http.Handler) http.Handler) {
	mux.Handle("GET /api/v1/backups", authenticated(http.HandlerFunc(h.List)))
	mux.Handle("POST /api/v1/backups/system/run", authenticated(http.HandlerFunc(h.RunSystemBackup)))
	mux.Handle("POST /api/v1/backups/applications/run", authenticated(http.HandlerFunc(h.RunApplicationsBackup)))
	mux.Handle("GET /api/v1/backups/{id}/download", authenticated(http.HandlerFunc(h.Download)))
	mux.Handle("DELETE /api/v1/backups/{id}", authenticated(http.HandlerFunc(h.Delete)))
	mux.Handle("POST /api/v1/backups/{id}/restore", authenticated(http.HandlerFunc(h.RestoreFromRecord)))
	mux.Handle("POST /api/v1/backups/restore/preflight", authenticated(http.HandlerFunc(h.PreflightRestore)))
	mux.Handle("POST /api/v1/backups/restore/confirm", authenticated(http.HandlerFunc(h.ConfirmRestore)))
}
