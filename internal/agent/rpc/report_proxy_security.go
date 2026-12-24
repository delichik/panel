package rpc

import (
	"context"
	"strings"
	"time"

	agentpb "panel/internal/agent/pb"
	agentproxysecurity "panel/internal/agent/proxysecurity"

	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	proxySecurityFlushInterval   = 5 * time.Second
	proxySecurityThresholdMinGap = 2 * time.Second
	proxySecurityRetryBackoff    = 5 * time.Second
)

func (h *reportHub) notifyProxySecurityLocked() {
	select {
	case h.proxySecurityWake <- struct{}{}:
	default:
	}
}

func (h *reportHub) proxySecurityConfigSnapshot() (agentproxysecurity.Config, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.proxySecurity, h.proxySecurity.Enabled
}

func normalizeProxySecurityControl(msg *agentpb.AgentProxySecurityConfig) agentproxysecurity.Config {
	if msg == nil {
		return agentproxysecurity.Config{}
	}
	name := strings.TrimSpace(msg.ContainerName)
	if name == "" {
		name = agentproxysecurity.DefaultContainerName
	}
	rules := make([]agentproxysecurity.RuleConfig, 0, len(msg.Rules))
	for _, rule := range msg.Rules {
		if rule == nil {
			continue
		}
		rules = append(rules, agentproxysecurity.RuleConfig{
			Category:           rule.Category,
			Mode:               rule.Mode,
			Threshold:          int(rule.Threshold),
			WindowSeconds:      int(rule.WindowSeconds),
			BanDurationSeconds: int(rule.BanDurationSeconds),
		})
	}
	return agentproxysecurity.Config{
		Enabled:        msg.Enabled,
		ContainerName:  name,
		Rules:          rules,
		IgnoredIPs:     append([]string(nil), msg.IgnoredIps...),
		SkipPrivateIPs: msg.SkipPrivateIps,
	}
}

// runProxySecurityWatcher follows the managed entrance-proxy container's stdout
// logs whenever Panel enables proxy security detection, classifies threats in
// memory, and broadcasts compact incremental reports over the report stream.
func (h *reportHub) runProxySecurityWatcher(ctx context.Context) {
	if h.runtime == nil {
		return
	}
	detector := agentproxysecurity.NewDetector(agentproxysecurity.Config{})
	var (
		activeCancel context.CancelFunc
		activeName   string
		lastFlush    time.Time
		flushCh      = make(chan struct{}, 1)
	)
	stopStream := func() {
		if activeCancel != nil {
			activeCancel()
			activeCancel = nil
			activeName = ""
		}
	}
	defer stopStream()

	startStream := func(containerName string) {
		streamCtx, cancel := context.WithCancel(ctx)
		activeCancel = cancel
		activeName = containerName
		go func(name string) {
			sinceUnix := time.Now().UTC().Unix()
			for {
				if streamCtx.Err() != nil {
					return
				}
				err := h.runtime.StreamContainerLogs(streamCtx, name, sinceUnix, func(line string) {
					if detector.ProcessLine(line) {
						select {
						case flushCh <- struct{}{}:
						default:
						}
					}
				})
				if streamCtx.Err() != nil {
					return
				}
				// Reconnect from now (overlap 1s) when nginx container restarts/recreates.
				_ = err
				sinceUnix = time.Now().UTC().Unix()
				timer := time.NewTimer(proxySecurityRetryBackoff)
				select {
				case <-streamCtx.Done():
					timer.Stop()
					return
				case <-timer.C:
				}
			}
		}(containerName)
	}

	ticker := time.NewTicker(proxySecurityFlushInterval)
	defer ticker.Stop()

	applyConfig := func() {
		cfg, enabled := h.proxySecurityConfigSnapshot()
		detector.UpdateConfig(cfg)
		if !enabled || len(cfg.Rules) == 0 {
			stopStream()
			return
		}
		target := strings.TrimSpace(cfg.ContainerName)
		if target == "" {
			target = agentproxysecurity.DefaultContainerName
		}
		if activeCancel == nil || activeName != target {
			stopStream()
			startStream(target)
		}
	}
	applyConfig()

	flush := func(force bool) {
		now := time.Now().UTC()
		if !force && !lastFlush.IsZero() && now.Sub(lastFlush) < proxySecurityThresholdMinGap {
			return
		}
		events := detector.Flush(now)
		if len(events) == 0 {
			return
		}
		lastFlush = now
		h.broadcastProxySecurityEvents(now, events)
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-h.proxySecurityWake:
			applyConfig()
		case <-flushCh:
			flush(false)
		case <-ticker.C:
			flush(true)
		}
	}
}

func (h *reportHub) broadcastProxySecurityEvents(at time.Time, events []agentproxysecurity.Event) {
	items := make([]*agentpb.AgentProxySecurityEvent, 0, len(events))
	for _, ev := range events {
		items = append(items, &agentpb.AgentProxySecurityEvent{
			ClientIp:         ev.ClientIP,
			Category:         ev.Category,
			Domain:           ev.Domain,
			SamplePath:       ev.SamplePath,
			LastStatus:       int32(ev.LastStatus),
			HitCount:         ev.HitCount,
			FirstSeenUnix:    ev.FirstSeenUnix,
			LastSeenUnix:     ev.LastSeenUnix,
			ThresholdReached: ev.ThresholdReached,
		})
	}
	report := &agentpb.AgentReport{
		SampleAt:      timestamppb.New(at.UTC()),
		Reason:        "proxy_security",
		ProxySecurity: &agentpb.AgentProxySecurityReport{Events: items},
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, watcher := range h.watchers {
		if watcher.cfg.proxySecuritySet && !watcher.cfg.proxySecurity.Enabled {
			continue
		}
		if !watcher.cfg.proxySecurity.Enabled {
			continue
		}
		sendReport(watcher.ch, report)
	}
}
