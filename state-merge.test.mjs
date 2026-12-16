import test from 'node:test';
import assert from 'node:assert/strict';
import { applyConflictChoice, mergeAttendanceState } from './state-merge.mjs';

const state = (overrides = {}) => ({
  company: { name: 'Packers' },
  workers: [{ id: 'w1', name: 'A' }],
  records: {
    'w1_2026-12': {
      rows: [{ st: '', at: '', upad: '' }, { st: '', at: '', upad: '' }]
    }
  },
  ...overrides
});

test('merges independent record fields from two devices', () => {
  const base = state();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.records['w1_2026-12'].rows[0].st = 'P';
  remote.records['w1_2026-12'].rows[1].at = '2';

  const result = mergeAttendanceState(base, local, remote);

  assert.equal(result.state.records['w1_2026-12'].rows[0].st, 'P');
  assert.equal(result.state.records['w1_2026-12'].rows[1].at, '2');
  assert.deepEqual(result.conflicts, []);
});

test('reports conflicting edits to the same field and applies the chosen value', () => {
  const base = state();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.records['w1_2026-12'].rows[0].st = 'P';
  remote.records['w1_2026-12'].rows[0].st = 'A';

  const result = mergeAttendanceState(base, local, remote);

  assert.equal(result.conflicts.length, 1);
  assert.deepEqual(result.conflicts[0].path, ['records', 'w1_2026-12', 'rows', '0', 'st']);
  applyConflictChoice(result.state, result.conflicts[0], result.conflicts[0].remote);
  assert.equal(result.state.records['w1_2026-12'].rows[0].st, 'A');
});

test('merges additions for different workers without replacing either list', () => {
  const base = state();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.workers.push({ id: 'w2', name: 'B' });
  remote.workers.push({ id: 'w3', name: 'C' });

  const result = mergeAttendanceState(base, local, remote);

  assert.deepEqual(result.state.workers.map((worker) => worker.id), ['w1', 'w2', 'w3']);
  assert.deepEqual(result.conflicts, []);
});

test('reports and resolves conflicting edits to a worker profile', () => {
  const base = state();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.workers[0].name = 'Local name';
  remote.workers[0].name = 'Cloud name';

  const result = mergeAttendanceState(base, local, remote);

  assert.equal(result.conflicts.length, 1);
  assert.deepEqual(result.conflicts[0].path, ['workers', 'w1', 'name']);
  applyConflictChoice(result.state, result.conflicts[0], result.conflicts[0].remote);
  assert.equal(result.state.workers[0].name, 'Cloud name');
});
