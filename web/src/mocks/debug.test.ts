import { describe, expect, it } from 'vitest';
import { debugTasks } from './debug';
import { taskDefinitions } from '@/pages/debug/debugModel';

describe('debugTasks mock', () => {
  it('reports event definitions that match the registered type count', () => {
    const snapshot = debugTasks();
    const definitions = taskDefinitions(snapshot);
    expect(definitions.length).toBeGreaterThan(0);
    expect(definitions.length).toBe(snapshot.tasks?.registeredTypes);
    expect(new Set(definitions.map((definition) => definition.type)).size).toBe(definitions.length);
    expect(definitions.some((definition) => definition.executable && definition.periodic)).toBe(true);
  });
});
