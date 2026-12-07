package registries

import (
	"net/http"

	httpx "panel/internal/platform/http"
)

func (h *Handler) RegisterRoutes(mux *http.ServeMux, auth httpx.Middleware) {
	mux.Handle("GET /api/v1/image-registries", auth(http.HandlerFunc(h.List)))
	mux.Handle("POST /api/v1/image-registries", auth(http.HandlerFunc(h.Create)))
	mux.Handle("GET /api/v1/image-registries/{id}", auth(http.HandlerFunc(h.Get)))
	mux.Handle("PUT /api/v1/image-registries/{id}", auth(http.HandlerFunc(h.Update)))
	mux.Handle("DELETE /api/v1/image-registries/{id}", auth(http.HandlerFunc(h.Delete)))
	mux.Handle("POST /api/v1/image-registries/{id}/test", auth(http.HandlerFunc(h.Test)))
}
