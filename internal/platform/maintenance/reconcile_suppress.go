package maintenance

import (
	"sync"
	"sync/atomic"
	"time"
)

type suppressKey struct {
	appID    string
	serverID string
}

// ReconcileSuppressor tracks in-memory, TTL-bounded leases that temporarily
// suppress automatic drift reconciliation for a specific (application, server)
// pair (for example during in-place stop -> persistent backup -> start).
// Leases are intentionally non-persistent so a Panel crash/restart immediately
// restores normal reconciliation.
type ReconcileSuppressor struct {
	mu      sync.Mutex
	nextID  atomic.Uint64
	leases  map[suppressKey]map[uint64]time.Time
	nowFunc func() time.Time
}

func NewReconcileSuppressor() *ReconcileSuppressor {
	return &ReconcileSuppressor{
		leases:  make(map[suppressKey]map[uint64]time.Time),
		nowFunc: time.Now,
	}
}

var defaultReconcileSuppressor = NewReconcileSuppressor()

func AcquireReconcileSuppress(appID, serverID string, ttl time.Duration) func() {
	return defaultReconcileSuppressor.Acquire(appID, serverID, ttl)
}

func IsReconcileSuppressed(appID, serverID string) bool {
	return defaultReconcileSuppressor.IsSuppressed(appID, serverID)
}

func (s *ReconcileSuppressor) Acquire(appID, serverID string, ttl time.Duration) func() {
	if s == nil || appID == "" || serverID == "" {
		return func() {}
	}
	if ttl <= 0 {
		ttl = 15 * time.Minute
	}
	key := suppressKey{appID: appID, serverID: serverID}
	id := s.nextID.Add(1)
	expiry := s.nowFunc().Add(ttl)

	s.mu.Lock()
	if s.leases == nil {
		s.leases = make(map[suppressKey]map[uint64]time.Time)
	}
	if s.leases[key] == nil {
		s.leases[key] = make(map[uint64]time.Time)
	}
	s.leases[key][id] = expiry
	s.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if entries, ok := s.leases[key]; ok {
				delete(entries, id)
				if len(entries) == 0 {
					delete(s.leases, key)
				}
			}
		})
	}
}

func (s *ReconcileSuppressor) IsSuppressed(appID, serverID string) bool {
	if s == nil || appID == "" || serverID == "" {
		return false
	}
	key := suppressKey{appID: appID, serverID: serverID}
	now := s.nowFunc()

	s.mu.Lock()
	defer s.mu.Unlock()
	entries, ok := s.leases[key]
	if !ok || len(entries) == 0 {
		return false
	}
	active := false
	for id, exp := range entries {
		if now.Before(exp) {
			active = true
		} else {
			delete(entries, id)
		}
	}
	if len(entries) == 0 {
		delete(s.leases, key)
	}
	return active
}
