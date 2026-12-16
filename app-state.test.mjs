import test from 'node:test';
import assert from 'node:assert/strict';
import './app-state.js';

const { isValidAttendanceState, pruneOldRecords } = globalThis.AttendanceAppState;

test('retention is based on current month, not the selected report month', () => {
  const state = {
    selectedMonth: '2024-01',
    records: {
      'w1_2026-09': {},
      'w1_2026-10': {},
      'w1_2026-12': {},
      'w1_2027-01': {}
    }
  };

  assert.equal(pruneOldRecords(state, '2026-12'), 1);
  assert.deepEqual(Object.keys(state.records), ['w1_2026-10', 'w1_2026-12', 'w1_2027-01']);
});

test('retention does not prune records when the month key is invalid', () => {
  const state = { records: { 'w1_2026-12': {} } };
  assert.equal(pruneOldRecords(state, '2026-13'), 0);
  assert.deepEqual(Object.keys(state.records), ['w1_2026-12']);
});

test('accepts a valid attendance state and rejects malformed records', () => {
  const valid = {
    workers: [{ id: 'w1', name: 'Worker' }],
    selectedMonth: '2026-12',
    records: { 'w1_2026-12': { rows: [{ st: 'P' }] } }
  };

  assert.equal(isValidAttendanceState(valid), true);
  assert.equal(isValidAttendanceState({ ...valid, records: null }), false);
  assert.equal(isValidAttendanceState({
    ...valid,
    records: { 'w1_2026-12': { rows: null } }
  }), false);
  assert.equal(isValidAttendanceState({
    ...valid,
    workers: [{ id: 'w1' }, { id: 'w1' }]
  }), false);
});
