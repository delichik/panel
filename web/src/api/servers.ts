import { apiClient, type ApiRequestOptions } from './client';
import type { OperationAccepted, ServerDto, ServerProbeInput, ServerProbeResult, ServerSaveInput } from '@/types/servers';
import type { NetworkProbeServerResults } from '@/types/networkProbe';
import type { SshAccessAttemptPage, SshAccessQuery, SshAccessSessionPage } from '@/types/sshAccess';
import type { ListPage } from '@/types/pagination';

export interface MetricsPoint {
  time: string;
}

export interface CpuMetricPoint extends MetricsPoint {
  usagePercent: number;
  /** 同一时间桶内原始采样的最小值/最大值；仅桶查询返回。 */
  usagePercentMin?: number;
  usagePercentMax?: number;
}

export interface MemoryMetricPoint extends MetricsPoint {
  usedBytes: number;
  totalBytes: number;
}

export interface NetworkMetricPoint extends MetricsPoint {
  rxBytesPerSecond: number;
  txBytesPerSecond: number;
  /** 同一时间桶内原始采样的最小值/最大值；仅桶查询返回。 */
  rxBytesPerSecondMin?: number;
  rxBytesPerSecondMax?: number;
  txBytesPerSecondMin?: number;
  txBytesPerSecondMax?: number;
}

export interface DiskIOMetricPoint extends MetricsPoint {
  readBytesPerSecond: number;
  writeBytesPerSecond: number;
  /** 同一时间桶内原始采样的最小值/最大值；未知侧省略。 */
  readBytesPerSecondMin?: number;
  readBytesPerSecondMax?: number;
  writeBytesPerSecondMin?: number;
  writeBytesPerSecondMax?: number;
}

export interface LoadMetricPoint extends MetricsPoint {
  load1: number;
  load5: number;
  load15: number;
}

export interface ServerMetricsLatest {
  time: string;
  cpuUsagePercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  diskUsedBytes: number;
  diskTotalBytes: number;
  diskSampledAt: string | null;
  load1: number;
  rxBytesPerSecond: number;
  txBytesPerSecond: number;
}

export interface ServerMetricsSeries {
  range: string;
  cpu: CpuMetricPoint[];
  memory: MemoryMetricPoint[];
  /** 磁盘仅保留当前值：最近一次有效磁盘采样，可能为 null。 */
  diskCurrent: MemoryMetricPoint | null;
  /** 读写字节速率历史序列。 */
  diskIo: DiskIOMetricPoint[];
  network: NetworkMetricPoint[];
  load: LoadMetricPoint[];
  /** 仅桶查询返回：最新原始样本，供卡片显示当前值。 */
  latest?: ServerMetricsLatest;
}

export type ServerMetricsRange = '1h' | '6h' | '1d' | '7d';

export const serversApi = {
  list(options?: ApiRequestOptions) {
    return apiClient.get<ListPage<ServerDto>>('/servers?pageSize=200', options).then((result) => result.items);
  },
  listPage(params: { page?: number; pageSize?: number; q?: string } = {}, options?: ApiRequestOptions) {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([name, value]) => { if (value !== undefined && value !== '') query.set(name, String(value)); });
    return apiClient.get<ListPage<ServerDto>>(`/servers${query.size ? `?${query}` : ''}`, options);
  },
  get(id: string, options?: ApiRequestOptions) {
    return apiClient.get<ServerDto>(`/servers/${encodeURIComponent(id)}`, options);
  },
  proxySecret(id: string) {
    return apiClient.get<{ serverId: string; proxyMode: string; socks5Address?: string; socks5Username?: string; socks5Password?: string }>(`/servers/${encodeURIComponent(id)}/proxy-secret`);
  },
  create(input: ServerSaveInput) {
    return apiClient.post<ServerDto>('/servers', input);
  },
  update(id: string, input: ServerSaveInput) {
    return apiClient.put<ServerDto>(`/servers/${encodeURIComponent(id)}`, input);
  },
  delete(id: string, options?: { cleanData?: boolean }) {
    const query = options?.cleanData ? '?cleanData=true' : '';
    return apiClient.delete<OperationAccepted | void>(`/servers/${encodeURIComponent(id)}${query}`);
  },
  probe(input: ServerProbeInput) {
    return apiClient.post<ServerProbeResult>('/servers/probe', input);
  },
  test(id: string) {
    return apiClient.post<ServerDto>(`/servers/${encodeURIComponent(id)}/test`);
  },
  trustHostKey(id: string) {
    return apiClient.post<ServerDto>(`/servers/${encodeURIComponent(id)}/trust-host-key`);
  },
  restart(id: string) {
    return apiClient.post<OperationAccepted>(`/servers/${encodeURIComponent(id)}/restart`);
  },
  deployAgent(id: string) {
    return apiClient.post<OperationAccepted>(`/servers/${encodeURIComponent(id)}/agent/deploy`);
  },
  metrics(id: string, range: ServerMetricsRange = '1h', options?: ApiRequestOptions) {
    return apiClient.get<ServerMetricsSeries>(`/servers/${encodeURIComponent(id)}/metrics?range=${encodeURIComponent(range)}`, options);
  },
  /** 24h 历史桶查询：服务端按 bucketSeconds 聚合，并返回最新原始样本 latest。 */
  metricsBucketed(id: string, range: ServerMetricsRange, bucketSeconds: number, options?: ApiRequestOptions) {
    return apiClient.get<ServerMetricsSeries>(`/servers/${encodeURIComponent(id)}/metrics?range=${encodeURIComponent(range)}&bucket=${bucketSeconds}`, options);
  },
  /** 该服务器上成功登录的 SSH 会话；state=open 只看在线会话。 */
  sshAccessSessions(id: string, query: SshAccessQuery & { state?: 'open' | 'closed' | 'all' } = {}, options?: ApiRequestOptions) {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([name, value]) => { if (value !== undefined && value !== '') params.set(name, String(value)); });
    return apiClient.get<SshAccessSessionPage>(`/servers/${encodeURIComponent(id)}/ssh-access/sessions${params.size ? `?${params}` : ''}`, options);
  },
  /** 该服务器上的 SSH 失败登录尝试，逐条保留精确时间。 */
  sshAccessAttempts(id: string, query: SshAccessQuery = {}, options?: ApiRequestOptions) {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([name, value]) => { if (value !== undefined && value !== '') params.set(name, String(value)); });
    return apiClient.get<SshAccessAttemptPage>(`/servers/${encodeURIComponent(id)}/ssh-access/attempts${params.size ? `?${params}` : ''}`, options);
  },
  /** 该节点作为探测源的最新结果与目标表；includeHistory 时附带最近 24h 历史。 */
  networkProbes(id: string, options?: ApiRequestOptions, includeHistory = false) {
    const query = includeHistory ? '?history=1' : '';
    return apiClient.get<NetworkProbeServerResults>(`/servers/${encodeURIComponent(id)}/network-probes${query}`, options)
      // 旧服务端/nil slice 可能返回 null；统一成数组，避免页面计算属性读 .length/.map 崩溃。
      .then((result) => ({
        ...result,
        nodes: result.nodes ?? [],
        results: result.results ?? [],
      }));
  },
};
