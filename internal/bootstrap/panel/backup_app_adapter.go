package panel

import (
	"context"
	"fmt"
	"io"
	"strings"

	agentclient "panel/internal/agent/client"
	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/applications"
	"panel/internal/modules/backups"
	containerization "panel/internal/modules/containers"
	server "panel/internal/modules/servers"
)

// backupAppAdapter bridges backups.AppBackupProvider to applications,
// containers, servers and the agent gRPC client without package cycles.
type backupAppAdapter struct {
	apps       *applications.Service
	containers *containerization.Service
	servers    *server.Service
	agent      *agentclient.GRPCClient
}

func (a *backupAppAdapter) ListBackupTargets(ctx context.Context) ([]backups.AppBackupTarget, error) {
	list, err := a.apps.List(ctx)
	if err != nil {
		return nil, err
	}
	targets := make([]backups.AppBackupTarget, 0, len(list))
	for _, app := range list {
		if !app.BackupEnabled {
			continue
		}
		// List() does not load application_persistent_locations (PersistentServers /
		// HasPersistentData), so hydrate each opted-in application via Get().
		full, err := a.apps.Get(ctx, app.ID)
		if err != nil {
			continue
		}
		target, err := a.buildTarget(ctx, full)
		if err != nil {
			continue
		}
		targets = append(targets, target)
	}
	return targets, nil
}

func (a *backupAppAdapter) GetBackupTarget(ctx context.Context, appID string) (backups.AppBackupTarget, error) {
	app, err := a.apps.Get(ctx, appID)
	if err != nil {
		return backups.AppBackupTarget{}, err
	}
	return a.buildTarget(ctx, app)
}

func (a *backupAppAdapter) buildTarget(ctx context.Context, app applications.Application) (backups.AppBackupTarget, error) {
	target := backups.AppBackupTarget{
		ApplicationID:   app.ID,
		ApplicationName: app.Name,
		BackupEnabled:   app.BackupEnabled,
		HasPersistent:   app.HasPersistentData || len(app.PersistentServers) > 0,
	}

	rt, rtErr := a.apps.Runtime(ctx, app.ID)

	// WritePersistentData requires serverID to be one of app.PersistentServers.
	// Prefer a persistent server that currently has a running instance, then
	// PersistentServers[0], and only fall back to DeploymentServers[0].
	serverID := ""
	if len(app.PersistentServers) > 0 {
		if rtErr == nil {
			persistentSet := make(map[string]struct{}, len(app.PersistentServers))
			for _, sid := range app.PersistentServers {
				if trimmed := strings.TrimSpace(sid); trimmed != "" {
					persistentSet[trimmed] = struct{}{}
				}
			}
			for _, inst := range rt.Instances {
				if _, ok := persistentSet[inst.ServerID]; ok && strings.EqualFold(inst.Status, "running") {
					serverID = inst.ServerID
					break
				}
			}
		}
		if serverID == "" {
			serverID = strings.TrimSpace(app.PersistentServers[0])
		}
	}
	if serverID == "" && len(app.DeploymentServers) > 0 {
		serverID = strings.TrimSpace(app.DeploymentServers[0])
	}
	target.ServerID = serverID
	if serverID != "" {
		if srv, err := a.servers.Get(ctx, serverID); err == nil {
			target.ServerName = srv.Name
		}
	}
	// Inspect current runtime instances to locate the running container on the
	// target server so we can stop/start it in-place without redeployment.
	if rtErr == nil {
		for _, inst := range rt.Instances {
			if serverID != "" && inst.ServerID != serverID {
				continue
			}
			if serverID == "" && inst.ServerID != "" {
				target.ServerID = inst.ServerID
				target.ServerName = inst.ServerName
			}
			if inst.ContainerID != "" {
				target.ContainerID = inst.ContainerID
			}
			if strings.EqualFold(inst.Status, "running") {
				target.IsRunning = true
			}
			break
		}
	}
	return target, nil
}

func (a *backupAppAdapter) StopContainerInPlace(ctx context.Context, serverID, containerID string) error {
	_, err := a.containers.ContainerAction(ctx, serverID, containerID, "stop")
	return err
}

func (a *backupAppAdapter) StartContainerInPlace(ctx context.Context, serverID, containerID string) error {
	_, err := a.containers.ContainerAction(ctx, serverID, containerID, "start")
	return err
}

func (a *backupAppAdapter) StreamPersistentArchive(ctx context.Context, appID, serverID string, dst io.Writer) error {
	return a.apps.WritePersistentData(ctx, appID, serverID, nil, dst)
}

func (a *backupAppAdapter) RestorePersistentArchiveInPlace(ctx context.Context, appID, serverID string, zipBytes []byte) error {
	srv, err := a.servers.Get(ctx, serverID)
	if err != nil {
		return err
	}
	baseURL := ""
	if srv.Traits != nil {
		baseURL = strings.TrimSpace(srv.Traits[agentcontract.TraitURL])
	}
	if baseURL == "" {
		return fmt.Errorf("server %s has no agent URL configured", serverID)
	}
	_, err = a.agent.RuntimePersistentRestore(ctx, baseURL, appID, zipBytes)
	return err
}
