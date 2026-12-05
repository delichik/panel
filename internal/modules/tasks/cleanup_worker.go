package tasks

import (
	"context"
	"sync"
	"time"

	platformevents "panel/internal/platform/events"
	"panel/internal/platform/logging"

	"go.uber.org/zap"
)

const (
	// defaultTaskRetention is how long terminal generic event_runs (and their
	// cascaded event_run_steps) are kept before retention cleanup removes them.
	defaultTaskRetention = 24 * time.Hour
	// defaultEventsRetention and defaultEventsMaxRows bound the diagnostic
	// process index in LogDB events.
	defaultEventsRetention = 30 * 24 * time.Hour
	defaultEventsMaxRows   = 50000
)

// CleanupOption customizes CleanupWorker behavior.
type CleanupOption func(*CleanupWorker)

// WithEventsStore enables periodic retention GC for the LogDB events index.
func WithEventsStore(store *platformevents.Store) CleanupOption {
	return func(w *CleanupWorker) {
		w.eventsStore = store
	}
}

type CleanupWorker struct {
	service     *Service
	eventsStore *platformevents.Store
	mu          sync.Mutex
	cancel      context.CancelFunc
	wg          sync.WaitGroup
}

func NewCleanupWorker(service *Service, opts ...CleanupOption) *CleanupWorker {
	w := &CleanupWorker{service: service}
	for _, opt := range opts {
		if opt != nil {
			opt(w)
		}
	}
	return w
}

func (w *CleanupWorker) Running() bool {
	if w == nil {
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.cancel != nil
}

func (w *CleanupWorker) Start(parent context.Context) {
	if w == nil || w.service == nil {
		return
	}
	w.mu.Lock()
	if w.cancel != nil {
		w.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	w.cancel = cancel
	w.wg.Add(1)
	w.mu.Unlock()
	go w.loop(ctx)
}

func (w *CleanupWorker) Stop() {
	if w == nil {
		return
	}
	w.mu.Lock()
	cancel := w.cancel
	w.cancel = nil
	w.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	w.wg.Wait()
}

func (w *CleanupWorker) loop(ctx context.Context) {
	defer w.wg.Done()
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	w.run(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.run(ctx)
		}
	}
}

func (w *CleanupWorker) run(ctx context.Context) {
	ctx = logging.With(ctx, logging.Context{StreamID: logging.NewStreamID(), Module: "tasks"})
	logger := logging.From(ctx)

	if deleted, err := w.service.CleanupRetained(ctx, defaultTaskRetention); err != nil {
		logger.Warn("task retention cleanup failed", zap.Error(err))
	} else if deleted > 0 {
		logger.Info("task retention cleanup deleted old generic runs", zap.Int64("deleted", deleted))
	}

	if res, err := w.service.CleanupDeployHistory(ctx, DeployCleanupOptions{
		Retention:       defaultDeployHistoryRetention,
		KeepPerInstance: defaultDeployHistoryKeepPerInstance,
		BatchSize:       defaultGCBatchSize,
	}); err != nil {
		logger.Warn("deploy run retention cleanup failed", zap.Error(err))
	} else if res.Compacted > 0 || res.Deleted > 0 {
		logger.Info("deploy run retention cleanup finished", zap.Int64("compacted", res.Compacted), zap.Int64("deleted", res.Deleted))
	}

	if res, err := w.service.CleanupApplicationRevisions(ctx, RevisionCleanupOptions{
		KeepPerApplication: defaultRevisionsKeepPerApp,
		BatchSize:          defaultGCBatchSize,
	}); err != nil {
		logger.Warn("application revision cleanup failed", zap.Error(err))
	} else if res.Compacted > 0 || res.Deleted > 0 {
		logger.Info("application revision cleanup finished", zap.Int64("compacted", res.Compacted), zap.Int64("deleted", res.Deleted))
	}

	if w.eventsStore != nil {
		if deleted, err := w.eventsStore.PruneRetained(ctx, defaultEventsRetention, defaultEventsMaxRows); err != nil {
			logger.Warn("events retention cleanup failed", zap.Error(err))
		} else if deleted > 0 {
			logger.Info("events retention cleanup deleted old process events", zap.Int64("deleted", deleted))
		}
	}
}
