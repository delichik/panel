package system

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/platform/linux"
	"panel/internal/platform/linux/remoteops"
)

var (
	rebootRequiredPath     = "/var/run/reboot-required"
	rebootRequiredPkgsPath = "/var/run/reboot-required.pkgs"
	bootIDPath             = "/proc/sys/kernel/random/boot_id"
)

const (
	maxRebootRequiredPkgsBytes = 8 * 1024
	maxRebootRequiredPkgsCount = 50
)

type LocalCollector struct{}

func (LocalCollector) OSRelease(_ context.Context) (linux.OSRelease, error) {
	b, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return linux.OSRelease{}, err
	}
	info := linux.ParseOSRelease(string(b))
	info.Supported = linux.Supported(info)
	return info, nil
}

func (LocalCollector) SystemTraits(ctx context.Context) (map[string]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	traits := map[string]string{
		"sys.cpu_cores":       strconv.Itoa(runtime.NumCPU()),
		"sys.memory_total_mb": strconv.FormatInt(readMemoryTotalBytes()/(1024*1024), 10),
		"sys.disk_total_gb":   strconv.FormatUint(readRootDiskTotalBytes()/(1024*1024*1024), 10),
		"sys.cpu_model":       readCPUModel(),
	}
	if hostname, err := os.Hostname(); err == nil {
		traits["sys.hostname"] = hostname
	}
	if nics := physicalNetworkInterfaces(); len(nics) > 0 {
		traits["sys.network_interfaces"] = strings.Join(nics, ", ")
	}
	status, err := (LocalCollector{}).UFWStatus(ctx)
	if err == nil {
		traits["sys.ufw_installed"] = strconv.FormatBool(status.Installed)
		traits["sys.ufw_active"] = strconv.FormatBool(status.Active)
	}
	rebootRequired, rebootPkgs := readRebootRequired()
	traits[agentcontract.TraitSystemRebootRequired] = strconv.FormatBool(rebootRequired)
	if rebootRequired && len(rebootPkgs) > 0 {
		traits[agentcontract.TraitSystemRebootRequiredPackages] = strings.Join(rebootPkgs, ", ")
	}
	if bootID := readBootID(); bootID != "" {
		traits[agentcontract.TraitSystemBootID] = bootID
	}
	return traits, nil
}

func readBootID() string {
	data, err := os.ReadFile(bootIDPath)
	if err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(string(data)))
}

func readRebootRequired() (bool, []string) {
	if _, err := os.Stat(rebootRequiredPath); err != nil {
		return false, nil
	}
	f, err := os.Open(rebootRequiredPkgsPath)
	if err != nil {
		return true, nil
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxRebootRequiredPkgsBytes))
	if err != nil {
		return true, nil
	}
	seen := make(map[string]struct{})
	var pkgs []string
	for _, line := range strings.Split(string(data), "\n") {
		name := strings.TrimSpace(line)
		if name == "" {
			continue
		}
		if _, dup := seen[name]; dup {
			continue
		}
		seen[name] = struct{}{}
		pkgs = append(pkgs, name)
		if len(pkgs) >= maxRebootRequiredPkgsCount {
			break
		}
	}
	return true, pkgs
}

func (LocalCollector) MetricsSnapshot(ctx context.Context, serverID string) (linux.MetricsSnapshot, error) {
	firstCPU, err := readCPUStat()
	if err != nil {
		return linux.MetricsSnapshot{}, err
	}
	firstNet, err := readNetworkTotals()
	if err != nil {
		return linux.MetricsSnapshot{}, err
	}
	// 磁盘 IO 是可选观测：不可用时只把 IO 标记为未可用，不影响其余指标。
	firstIO, firstIOErr := readDiskIOTotals()
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return linux.MetricsSnapshot{}, ctx.Err()
	case <-timer.C:
	}
	secondCPU, err := readCPUStat()
	if err != nil {
		return linux.MetricsSnapshot{}, err
	}
	secondNet, err := readNetworkTotals()
	if err != nil {
		return linux.MetricsSnapshot{}, err
	}
	secondIO, secondIOErr := readDiskIOTotals()
	diskIOAvailable := firstIOErr == nil && secondIOErr == nil
	var diskReadRate, diskWriteRate float64
	if diskIOAvailable {
		diskReadRate = float64(maxInt64(0, secondIO.readBytes-firstIO.readBytes))
		diskWriteRate = float64(maxInt64(0, secondIO.writeBytes-firstIO.writeBytes))
	}
	memTotal, memAvailable := readMemoryStats()
	diskTotal, diskUsed := readRootDiskUsage()
	hostname, _ := os.Hostname()
	osInfo, _ := (LocalCollector{}).OSRelease(ctx)
	kernel := readKernelVersion()
	uptime := readUptimeSeconds()
	load := readFirstLine("/proc/loadavg")
	load1, load5, load15 := parseLoadAverage(load)
	load = normalizedLoadAverage(load)
	return linux.MetricsSnapshot{
		ServerID:           serverID,
		Time:               time.Now().UTC(),
		CPUUsagePercent:    cpuUsage(firstCPU, secondCPU),
		MemoryTotalBytes:   memTotal,
		MemoryUsedBytes:    maxInt64(0, memTotal-memAvailable),
		DiskTotalBytes:     int64(diskTotal),
		DiskUsedBytes:      int64(diskUsed),
		DiskUsageSampled:   true,
		DiskIOAvailable:    diskIOAvailable,
		DiskReadBytesRate:  diskReadRate,
		DiskWriteBytesRate: diskWriteRate,
		NetworkRxBytesRate: float64(maxInt64(0, secondNet.rx-firstNet.rx)),
		NetworkTxBytesRate: float64(maxInt64(0, secondNet.tx-firstNet.tx)),
		Status: linux.SystemStatus{
			Hostname:      hostname,
			KernelVersion: kernel,
			OSVersion:     osInfo.PrettyName,
			ServerTime:    time.Now().UTC(),
			UptimeSeconds: uptime,
			LoadAverage:   load,
			Load1:         load1,
			Load5:         load5,
			Load15:        load15,
		},
	}, nil
}

func (LocalCollector) CPUUsage(ctx context.Context) (float64, error) {
	firstCPU, err := readCPUStat()
	if err != nil {
		return 0, err
	}
	if err := sleepContext(ctx, time.Second); err != nil {
		return 0, err
	}
	secondCPU, err := readCPUStat()
	if err != nil {
		return 0, err
	}
	return cpuUsage(firstCPU, secondCPU), nil
}

// NetworkTotals 返回除 lo 外所有网卡的累计收发字节数。速率由报告中心基于
// 相邻读数的时间差计算，这里不做窗口采样。
func (LocalCollector) NetworkTotals(_ context.Context) (int64, int64, error) {
	totals, err := readNetworkTotals()
	if err != nil {
		return 0, 0, err
	}
	return totals.rx, totals.tx, nil
}

// DiskIOTotals 返回 /proc/diskstats 中物理块设备的累计读写字节数。速率由
// 报告中心基于相邻读数的时间差计算，这里不做窗口采样。
func (LocalCollector) DiskIOTotals(ctx context.Context) (readBytes, writeBytes int64, err error) {
	if err := ctx.Err(); err != nil {
		return 0, 0, err
	}
	totals, err := readDiskIOTotals()
	if err != nil {
		return 0, 0, err
	}
	return totals.readBytes, totals.writeBytes, nil
}

func (LocalCollector) MemoryStats(ctx context.Context) (total, used int64, err error) {
	if err := ctx.Err(); err != nil {
		return 0, 0, err
	}
	total, available := readMemoryStats()
	return total, maxInt64(0, total-available), nil
}

func (LocalCollector) DiskUsage(ctx context.Context) (total, used int64, err error) {
	if err := ctx.Err(); err != nil {
		return 0, 0, err
	}
	diskTotal, diskUsed := readRootDiskUsage()
	return int64(diskTotal), int64(diskUsed), nil
}

func (LocalCollector) SystemStatus(ctx context.Context) (linux.SystemStatus, error) {
	if err := ctx.Err(); err != nil {
		return linux.SystemStatus{}, err
	}
	hostname, _ := os.Hostname()
	osInfo, _ := (LocalCollector{}).OSRelease(ctx)
	kernel := readKernelVersion()
	uptime := readUptimeSeconds()
	load := readFirstLine("/proc/loadavg")
	load1, load5, load15 := parseLoadAverage(load)
	return linux.SystemStatus{
		Hostname:      hostname,
		KernelVersion: kernel,
		OSVersion:     osInfo.PrettyName,
		ServerTime:    time.Now().UTC(),
		UptimeSeconds: uptime,
		LoadAverage:   normalizedLoadAverage(load),
		Load1:         load1,
		Load5:         load5,
		Load15:        load15,
	}, nil
}

func sleepContext(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func parseLoadAverage(raw string) (float64, float64, float64) {
	fields := strings.Fields(raw)
	if len(fields) < 3 {
		return 0, 0, 0
	}
	load1, _ := strconv.ParseFloat(fields[0], 64)
	load5, _ := strconv.ParseFloat(fields[1], 64)
	load15, _ := strconv.ParseFloat(fields[2], 64)
	return load1, load5, load15
}

func normalizedLoadAverage(raw string) string {
	fields := strings.Fields(raw)
	if len(fields) < 3 {
		return ""
	}
	return strings.Join(fields[:3], " ")
}

func (LocalCollector) UFWStatus(ctx context.Context) (remoteops.UFWStatus, error) {
	if _, err := exec.LookPath("ufw"); err != nil {
		return remoteops.UFWStatus{Installed: false, Status: "not_installed"}, nil
	}
	verbose, err := runCommand(ctx, time.Minute, "ufw", "status", "verbose")
	if err != nil {
		return remoteops.UFWStatus{}, err
	}
	numbered, err := runCommand(ctx, time.Minute, "ufw", "status", "numbered")
	if err != nil {
		return remoteops.UFWStatus{}, err
	}
	raw := "panel_ufw_installed=true\n" + verbose + "\npanel_ufw_numbered_begin\n" + numbered
	return remoteops.ParseUFWStatus(raw), nil
}

func runCommand(ctx context.Context, timeout time.Duration, name string, args ...string) (string, error) {
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	out, err := exec.CommandContext(runCtx, name, args...).CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("%s: %w: %s", name, err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

func readCPUModel() string {
	return readCPUModelFrom("/proc/cpuinfo")
}

func readCPUModelFrom(path string) string {
	file, err := os.Open(path)
	if err != nil {
		return "unknown"
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	fallback := ""
	for scanner.Scan() {
		key, value, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(key)) {
		case "model name", "hardware":
			return value
		case "processor":
			if _, err := strconv.Atoi(value); err != nil && fallback == "" {
				fallback = value
			}
		}
	}
	if fallback != "" {
		return fallback
	}
	return "unknown"
}

func physicalNetworkInterfaces() []string {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []string
	for _, iface := range interfaces {
		if isVirtualNetworkInterface(iface.Name) {
			continue
		}
		if _, err := os.Stat("/sys/class/net/" + iface.Name + "/device"); err != nil {
			continue
		}
		addresses, _ := iface.Addrs()
		if len(addresses) == 0 {
			out = append(out, iface.Name+"|link|")
			continue
		}
		for _, address := range addresses {
			family := "inet6"
			if ip, _, err := net.ParseCIDR(address.String()); err == nil && ip.To4() != nil {
				family = "inet"
			}
			out = append(out, iface.Name+"|"+family+"|"+address.String())
		}
	}
	return out
}

type cpuStat struct {
	total uint64
	idle  uint64
}

func readCPUStat() (cpuStat, error) {
	line := readFirstLine("/proc/stat")
	fields := strings.Fields(line)
	if len(fields) < 5 || fields[0] != "cpu" {
		return cpuStat{}, errors.New("invalid /proc/stat cpu line")
	}
	var out cpuStat
	for index, field := range fields[1:] {
		value, _ := strconv.ParseUint(field, 10, 64)
		out.total += value
		if index == 3 || index == 4 {
			out.idle += value
		}
	}
	return out, nil
}

func cpuUsage(first, second cpuStat) float64 {
	total := second.total - first.total
	idle := second.idle - first.idle
	if total == 0 || idle > total {
		return 0
	}
	return 100 * float64(total-idle) / float64(total)
}

type networkTotals struct {
	rx int64
	tx int64
}

func readNetworkTotals() (networkTotals, error) {
	file, err := os.Open("/proc/net/dev")
	if err != nil {
		return networkTotals{}, err
	}
	defer file.Close()
	var out networkTotals
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		name, values, ok := strings.Cut(scanner.Text(), ":")
		if !ok || strings.TrimSpace(name) == "lo" {
			continue
		}
		fields := strings.Fields(values)
		if len(fields) < 9 {
			continue
		}
		rx, _ := strconv.ParseInt(fields[0], 10, 64)
		tx, _ := strconv.ParseInt(fields[8], 10, 64)
		out.rx += rx
		out.tx += tx
	}
	return out, scanner.Err()
}

func readMemoryStats() (total, available int64) {
	file, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0, 0
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		key, value, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		fields := strings.Fields(value)
		if len(fields) == 0 {
			continue
		}
		kib, _ := strconv.ParseInt(fields[0], 10, 64)
		switch key {
		case "MemTotal":
			total = kib * 1024
		case "MemAvailable":
			available = kib * 1024
		}
	}
	return total, available
}

func readMemoryTotalBytes() int64 {
	total, _ := readMemoryStats()
	return total
}

func readRootDiskTotalBytes() uint64 {
	total, _ := readRootDiskUsage()
	return total
}

func readKernelVersion() string {
	return strings.TrimSpace(readFirstLine("/proc/sys/kernel/osrelease"))
}

func readUptimeSeconds() int64 {
	fields := strings.Fields(readFirstLine("/proc/uptime"))
	if len(fields) == 0 {
		return 0
	}
	value, _ := strconv.ParseFloat(fields[0], 64)
	return int64(value)
}

func readFirstLine(path string) string {
	file, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	if scanner.Scan() {
		return strings.TrimSpace(scanner.Text())
	}
	return ""
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func isVirtualNetworkInterface(name string) bool {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" || name == "lo" {
		return true
	}
	for _, prefix := range []string{"docker", "veth", "br-", "virbr", "cni", "flannel", "cali", "tun", "tap", "wg", "zt"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	if _, err := strconv.Atoi(name); err == nil {
		return true
	}
	return false
}
