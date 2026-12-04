package backups

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRestoreAppPageDoesNotServeHTMLForUnknownAPI(t *testing.T) {
	app := &RestoreApp{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/settings/public-branding", nil)
	rec := httptest.NewRecorder()

	app.fallback(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
	if contentType := rec.Header().Get("Content-Type"); !strings.Contains(contentType, "application/json") {
		t.Fatalf("expected JSON response, got %q", contentType)
	}
	if strings.Contains(rec.Body.String(), "<!doctype html") {
		t.Fatal("expected API fallback not to serve restore HTML")
	}
}

func TestRestoreAppFallbackDoesNotServeHTMLForBusinessRoutes(t *testing.T) {
	app := &RestoreApp{}
	req := httptest.NewRequest(http.MethodGet, "/applications/apps", nil)
	rec := httptest.NewRecorder()

	app.fallback(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "<!doctype html") {
		t.Fatal("expected business route fallback not to serve restore HTML")
	}
}
