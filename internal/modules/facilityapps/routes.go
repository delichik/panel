package facilityapps

import (
	"net/http"

	httpx "panel/internal/platform/http"
)

func (h *Handler) RegisterRoutes(mux *http.ServeMux, auth httpx.Middleware) {
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy", auth(http.HandlerFunc(h.ReverseProxy)))
	mux.Handle("PUT /api/v1/facility-apps/reverse-proxy/settings", auth(http.HandlerFunc(h.SaveReverseProxySettings)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/image/check", auth(http.HandlerFunc(h.CheckReverseProxyImage)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/image/update", auth(http.HandlerFunc(h.UpdateReverseProxyImage)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/image/rollback", auth(http.HandlerFunc(h.RollbackReverseProxyImage)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/image/resume", auth(http.HandlerFunc(h.ResumeReverseProxyImage)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/proxy-plane", auth(http.HandlerFunc(h.ProxyPlane)))
	mux.Handle("PUT /api/v1/facility-apps/reverse-proxy/proxy-plane", auth(http.HandlerFunc(h.SaveProxyPlane)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/config-records", auth(http.HandlerFunc(h.ConfigRecords)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/config-records/{recordId}", auth(http.HandlerFunc(h.ConfigRecord)))
	mux.Handle("DELETE /api/v1/facility-apps/reverse-proxy/config-records/{recordId}", auth(http.HandlerFunc(h.DeleteConfigRecord)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/config-records/{recordId}/apply", auth(http.HandlerFunc(h.ApplyConfigRecord)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/diagnostics", auth(http.HandlerFunc(h.ReverseProxyDiagnostics)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/security/events", auth(http.HandlerFunc(h.ListSecurityEvents)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/security/events/{id}/ignore", auth(http.HandlerFunc(h.SetSecurityEventIgnored)))
	mux.Handle("DELETE /api/v1/facility-apps/reverse-proxy/security/events", auth(http.HandlerFunc(h.ClearSecurityEvents)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/security/bans", auth(http.HandlerFunc(h.ListSecurityBans)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/security/bans", auth(http.HandlerFunc(h.CreateSecurityBan)))
	mux.Handle("DELETE /api/v1/facility-apps/reverse-proxy/security/bans/{id}", auth(http.HandlerFunc(h.DeleteSecurityBan)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/reconcile", auth(http.HandlerFunc(h.ReconcileReverseProxy)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/dns-sync", auth(http.HandlerFunc(h.SyncReverseProxyDNS)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/edit-sessions", auth(http.HandlerFunc(h.BeginFacilityEditSession)))
	mux.Handle("PATCH /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/draft", auth(http.HandlerFunc(h.PatchFacilityEditSession)))
	mux.Handle("PUT /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/assets/{assetName}", auth(http.HandlerFunc(h.PutFacilityEditAsset)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/assets/{assetName}/content", auth(http.HandlerFunc(h.DownloadFacilityEditAsset)))
	mux.Handle("DELETE /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/assets/{assetName}", auth(http.HandlerFunc(h.DeleteFacilityEditAsset)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/validate", auth(http.HandlerFunc(h.ValidateFacilityEditSession)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/preview", auth(http.HandlerFunc(h.PreviewFacilityEditSession)))
	mux.Handle("POST /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}/commit", auth(http.HandlerFunc(h.CommitFacilityEditSession)))
	mux.Handle("DELETE /api/v1/facility-apps/reverse-proxy/edit-sessions/{id}", auth(http.HandlerFunc(h.DiscardFacilityEditSession)))
	mux.Handle("GET /api/v1/facility-apps/reverse-proxy/static-assets/{assetName}/content", auth(http.HandlerFunc(h.DownloadStaticAsset)))
	mux.Handle("GET /api/v1/facility-apps/storage-share", auth(http.HandlerFunc(h.StorageShare)))
	mux.Handle("PUT /api/v1/facility-apps/storage-share", auth(http.HandlerFunc(h.SaveStorageShare)))
	mux.Handle("POST /api/v1/facility-apps/storage-share/reconcile", auth(http.HandlerFunc(h.ReconcileStorageShare)))
	mux.Handle("GET /api/v1/facility-apps/storage-share/status", auth(http.HandlerFunc(h.StorageShareStatusHandler)))
	mux.Handle("DELETE /api/v1/facility-apps/storage-share", auth(http.HandlerFunc(h.DeleteStorageShare)))
	mux.Handle("GET /api/v1/facility-apps/storage-share/partitions/{id}/download", auth(http.HandlerFunc(h.DownloadStoragePartition)))
	mux.Handle("DELETE /api/v1/facility-apps/storage-share/partitions/{id}", auth(http.HandlerFunc(h.DeleteStoragePartition)))
}
