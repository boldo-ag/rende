import { describe, expect, it } from 'vitest';

import { RECENT_JOBS, sidebarGroups, sidebarOpen, type SidebarRow } from '@/lib/jobs/sidebar-view';

const row = (number: number, status: SidebarRow['status']): SidebarRow => ({ number, name: `Job ${number}`, status });

describe('the jobs sidebar (16/10/2026, option E)', () => {
  it('groups the active jobs by state, the newest first, and skips the empty groups', () => {
    const groups = sidebarGroups([row(25, 'RENDERING'), row(47, 'QUEUED'), row(44, 'RENDERING'), row(48, 'QUEUED')], []);
    expect(groups.map((group) => [group.key, group.count, group.jobs.map((job) => job.number)])).toEqual([
      ['rendering', 2, [44, 25]],
      ['queued', 2, [48, 47]],
    ]);
    expect(groups[0]?.jobs[0]).toEqual({ number: 44, name: 'Job 44', state: 'rendering' });
  });

  it('ends with the last 10 that finished (done, failed or canceled), in the order they came', () => {
    const recent = [row(30, 'DONE'), row(29, 'FAILED'), row(28, 'CANCELED'), ...Array.from({ length: 12 }, (_, i) => row(20 - i, 'DONE'))];
    const groups = sidebarGroups([row(31, 'PAUSED')], recent);
    expect(groups.map((group) => group.key)).toEqual(['paused', 'recent']);
    const last = groups[1];
    expect(last?.count).toBeNull();
    expect(last?.jobs).toHaveLength(RECENT_JOBS);
    expect(last?.jobs.slice(0, 3).map((job) => job.state)).toEqual(['done', 'failed', 'canceled']);
  });

  it('is open unless the person closed it', () => {
    expect(sidebarOpen(undefined)).toBe(true);
    expect(sidebarOpen('open')).toBe(true);
    expect(sidebarOpen('closed')).toBe(false);
  });
});
