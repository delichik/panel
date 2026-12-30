package docker

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

const httpTunnelDialTimeout = 5 * time.Second

// OpenHTTPTunnel dials a port inside a Panel-managed application container.
// The container identity is verified from Docker labels so a tunnel request can
// never reach an arbitrary host or container network address.
func (r *LocalRuntime) OpenHTTPTunnel(ctx context.Context, applicationID, instanceID, containerName string, port int) (net.Conn, error) {
	if r == nil || r.client == nil {
		return nil, errors.New("runtime is not configured")
	}
	if port <= 0 || port > 65535 {
		return nil, fmt.Errorf("invalid container port %d", port)
	}
	name := strings.TrimSpace(containerName)
	if name == "" {
		name = containerNameForInstance(instanceID)
	}
	if name == "" {
		return nil, errors.New("container name is required")
	}
	inspect, err := r.client.inspectContainer(ctx, name)
	if err != nil {
		return nil, err
	}
	if !inspect.State.Running {
		return nil, ErrContainerNotRunning
	}
	labels := inspect.Config.Labels
	if strings.TrimSpace(labels["panel.application.managed"]) != "true" {
		return nil, errors.New("container is not managed by panel")
	}
	if appID := strings.TrimSpace(applicationID); appID != "" && strings.TrimSpace(labels["panel.application.id"]) != appID {
		return nil, errors.New("container application does not match tunnel target")
	}
	if instID := strings.TrimSpace(instanceID); instID != "" && strings.TrimSpace(labels["panel.application.instance.id"]) != instID {
		return nil, errors.New("container instance does not match tunnel target")
	}
	ip := strings.TrimSpace(inspect.NetworkSettings.Networks[managedBridgeNetwork].IPAddress)
	if ip == "" {
		for _, network := range inspect.NetworkSettings.Networks {
			if candidate := strings.TrimSpace(network.IPAddress); candidate != "" {
				ip = candidate
				break
			}
		}
	}
	if ip == "" {
		ip = strings.TrimSpace(inspect.NetworkSettings.IPAddress)
	}
	if ip == "" {
		return nil, errors.New("container has no network address")
	}
	dialer := net.Dialer{Timeout: httpTunnelDialTimeout}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(ip, strconv.Itoa(port)))
	if err != nil {
		return nil, fmt.Errorf("connect container port %d: %w", port, err)
	}
	return conn, nil
}
