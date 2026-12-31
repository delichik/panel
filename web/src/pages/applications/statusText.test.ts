import { describe, expect, it } from 'vitest';
import { translate } from '@/i18n';
import {
  describeAppError,
  instanceStatusLabel,
  operationStageLabel,
  operationStatusLabel,
  operationTypeLabel,
  runtimeStatusLabel,
  type TranslateFn,
} from './statusText';

function translator(locale: 'en' | 'zh-CN'): TranslateFn {
  return (key, params) => translate(key, params, locale);
}

describe('application status labels', () => {
  it('localizes deployment and instance statuses in both locales', () => {
    const en = translator('en');
    const zh = translator('zh-CN');
    expect(runtimeStatusLabel('partially_deployed', en)).toBe('Partially deployed');
    expect(runtimeStatusLabel('partially_deployed', zh)).toBe('部分部署');
    expect(runtimeStatusLabel('deployed', zh)).toBe('已部署');
    expect(runtimeStatusLabel('running', zh)).toBe('运行中');
    expect(runtimeStatusLabel('exited', zh)).toBe('已退出');
    expect(runtimeStatusLabel('stopped', zh)).toBe('已停止');
    expect(runtimeStatusLabel('pending', zh)).toBe('等待中');
    expect(instanceStatusLabel('exited', en)).toBe('Exited');
    expect(instanceStatusLabel('exited', zh)).toBe('已退出');
    expect(instanceStatusLabel('stopped', en)).toBe('Stopped');
    expect(instanceStatusLabel('running', zh)).toBe('运行中');
  });

  it('falls back to the raw value for unknown statuses', () => {
    const zh = translator('zh-CN');
    expect(runtimeStatusLabel('weird_state', zh)).toBe('weird_state');
    expect(instanceStatusLabel('custom_state', zh)).toBe('custom_state');
    expect(operationStatusLabel('legacy_state', zh)).toBe('legacy_state');
    expect(operationTypeLabel('custom_action', zh)).toBe('custom_action');
    expect(operationStageLabel('custom_stage', zh)).toBe('custom_stage');
    expect(runtimeStatusLabel('', zh)).toBe('');
    expect(instanceStatusLabel(undefined, zh)).toBe('');
  });

  it('localizes operation status, type and stage through the shared dictionaries', () => {
    const en = translator('en');
    const zh = translator('zh-CN');
    expect(operationStatusLabel('running', en)).toBe('Running');
    expect(operationStatusLabel('running', zh)).toBe('执行中');
    expect(operationStatusLabel('waiting', zh)).toBe('等待中');
    expect(operationStatusLabel('failed_retryable', zh)).toBe('失败，等待重试');
    expect(operationStatusLabel('result_unknown', zh)).toBe('系统核实中');
    expect(operationStatusLabel('execution_monitoring', zh)).toBe('监控中');
    expect(operationTypeLabel('apply', zh)).toBe('应用');
    expect(operationTypeLabel('deploy', en)).toBe('Deploy');
    expect(operationStageLabel('verify_running', zh)).toBe('确认运行状态');
    expect(operationStageLabel('create_container', en)).toBe('Create container');
    expect(operationStageLabel('cleanup_legacy_workspace', zh)).toBe('清理旧版工作区');
  });
});

describe('application error summaries', () => {
  it('summarizes known runtime errors and keeps the raw text', () => {
    const zh = translator('zh-CN');
    const en = translator('en');
    expect(describeAppError('health check timed out', zh)).toEqual({ summary: '健康检查超时', raw: ['health check timed out'] });
    expect(describeAppError('Health check timed out.', en)).toEqual({ summary: 'Health check timed out', raw: ['Health check timed out.'] });
    expect(describeAppError('srv-edge-lax agent report is stale.', zh)?.summary).toBe('Agent 上报已过期');
    expect(describeAppError('agent report stale for 12m', zh)?.summary).toBe('Agent 上报已过期');
    expect(describeAppError('exit code 137', en)?.summary).toBe('The app exited with code 137');
    expect(describeAppError('Worker exited after retry budget was exhausted.', zh)?.summary).toBe('重试次数用尽，应用已退出');
    expect(describeAppError('readiness probe failed', zh)?.summary).toBe('就绪检查失败');
    expect(describeAppError('Canary probe failed: /ready returned 503 for 3 consecutive checks.', zh)?.summary)
      .toBe('探测 /ready 连续 3 次返回 503');
    expect(describeAppError('Canary probe failed.', en)?.summary).toBe('Health probe failed');
    expect(describeAppError('Failed to fetch', zh)?.summary).toBe('网络请求失败，请检查网络连接后重试。');
    expect(describeAppError('Request timed out after 30s', en)?.summary).toBe('The request timed out');
  });

  it('falls back to the first raw message and keeps extra detail messages', () => {
    const en = translator('en');
    expect(describeAppError('Something odd happened.', en)).toEqual({ summary: 'Something odd happened.', raw: [] });
    expect(describeAppError(['One target failed.', 'Worker exited with code 137.'], en)).toEqual({
      summary: 'The app exited with code 137',
      raw: ['One target failed.', 'Worker exited with code 137.'],
    });
    expect(describeAppError(['', null, undefined], en)).toBeNull();
  });

  it('summarizes a known detail even when the headline is generic', () => {
    const en = translator('en');
    expect(describeAppError(['Deployment failed.', 'health check timed out'], en)).toEqual({
      summary: 'Health check timed out',
      raw: ['Deployment failed.', 'health check timed out'],
    });
  });
});
