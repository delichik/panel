package server

import (
	"os"
	"strings"
	"sync"
)

var (
	panelBootIDPath  = "/proc/sys/kernel/random/boot_id"
	panelBootIDOnce  sync.Once
	panelBootIDValue string
	// readLocalBootID is a package hook so tests can override Panel's boot_id
	// without mutating sync.Once state.
	readLocalBootID = cachedLocalBootID
)

func cachedLocalBootID() string {
	panelBootIDOnce.Do(func() {
		panelBootIDValue = readBootIDFrom(panelBootIDPath)
	})
	return panelBootIDValue
}

func readBootIDFrom(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return normalizeBootID(string(data))
}

func normalizeBootID(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func isPanelHostBootID(localBootID, serverBootID string) bool {
	local := normalizeBootID(localBootID)
	remote := normalizeBootID(serverBootID)
	return local != "" && remote != "" && local == remote
}
