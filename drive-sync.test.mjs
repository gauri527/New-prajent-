import test from 'node:test';
import assert from 'node:assert/strict';

test('authorizes and updates the latest additional Drive backup', async () => {
  const storage = new Map();
  const calls = [];
  const listeners = new Map();
  const status = { textContent: '' };
  let fileExists = false;
  const button = {
    textContent: '',
    disabled: false,
    addEventListener: (name, callback) => listeners.set(name, callback)
  };
  const state = {
    workers: [{ id: 'w1', name: 'Worker One' }],
    records: { 'w1_2026-12': { rows: [{ st: 'P' }] } }
  };

  globalThis.window = {
    attendanceCloudUser: null,
    attendanceCloud: {
      requestDriveAccess: async () => ({ accessToken: 'test-token', uid: 'user-1' })
    },
    getAttendanceState: () => structuredClone(state),
    addEventListener: (name, callback) => listeners.set(name, callback)
  };
  globalThis.document = {
    getElementById: (id) => id === 'driveAutoSyncStatus' ? status : button
  };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key)
  };
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), ...options });
    if (options.method === undefined) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          files: fileExists ? [{ id: 'drive-file-1', name: 'VP Attendance Card Auto Backup.json' }] : []
        })
      };
    }
    if (options.method === 'POST') fileExists = true;
    return { ok: true, status: 200, json: async () => ({ id: 'drive-file-1' }) };
  };

  await import(`./drive-sync.mjs?test=${Date.now()}`);
  await window.attendanceDriveSync.enable();
  listeners.get('attendance-cloud-user-changed')({
    detail: { uid: 'user-1', email: 'worker@example.com' }
  });
  assert.match(status.textContent, /Gmail जुड़ा है/);
  await window.attendanceDriveSync.enable();
  await window.attendanceDriveSync.syncNow();
  state.records['w1_2026-12'].rows[0].st = 'A';
  await window.attendanceDriveSync.syncNow();

  assert.equal(storage.get('vp_attendance_drive_sync_enabled'), 'true');
  assert.equal(calls.length, 4);
  assert.match(calls[0].url, /www\.googleapis\.com\/drive\/v3\/files\?/);
  assert.match(calls[0].url, /appProperties/);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers.Authorization, 'Bearer test-token');
  assert.match(calls[1].headers['Content-Type'], /^multipart\/related; boundary=/);
  assert.match(calls[1].body, /VP Attendance Card Auto Backup\.json/);
  assert.match(calls[1].body, /Worker One/);
  assert.equal(calls[3].method, 'PATCH');
  assert.match(calls[3].url, /drive-file-1\?uploadType=multipart/);
  assert.match(calls[3].body, /"st":"A"/);
  assert.match(status.textContent, /Google Drive पर backup updated/);
});

test('keeps redirect authorization until Firebase restores the matching user', async () => {
  const storage = new Map([
    ['vp_attendance_drive_sync_enabled', 'true'],
    ['vp_attendance_drive_redirect_pending', 'user-1']
  ]);
  const listeners = new Map();
  const status = { textContent: '' };
  let resolveCloudReady;
  let resolveRedirectAccess;
  const button = {
    textContent: '',
    disabled: false,
    addEventListener: (name, callback) => listeners.set(name, callback)
  };
  globalThis.window = {
    attendanceCloudUser: null,
    attendanceCloudReady: new Promise((resolve) => {
      resolveCloudReady = resolve;
    }),
    attendanceCloud: {
      resolveDriveRedirectAccess: () => new Promise((resolve) => {
        resolveRedirectAccess = resolve;
      })
    },
    getAttendanceState: () => ({}),
    addEventListener: (name, callback) => listeners.set(name, callback)
  };
  globalThis.document = {
    getElementById: (id) => id === 'driveAutoSyncStatus' ? status : button
  };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key)
  };
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  await import(`./drive-sync.mjs?redirect-test=${Date.now()}`);
  assert.match(button.textContent, /अनुमति जाँची जा रही है/);
  assert.equal(button.disabled, true);

  resolveCloudReady();
  await new Promise((resolve) => setImmediate(resolve));
  listeners.get('attendance-cloud-user-changed')({
    detail: { uid: 'user-1', email: 'worker@example.com' }
  });
  assert.match(status.textContent, /Google अनुमति पूरी करके ऐप पर लौटें/);
  assert.match(button.textContent, /अनुमति जाँची जा रही है/);

  resolveRedirectAccess({ accessToken: 'redirect-token', uid: 'user-1' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(button.textContent, /Auto Backup बंद करें/);
  assert.match(status.textContent, /Google Drive जुड़ गया/);
  assert.equal(button.disabled, false);
  assert.equal(storage.get('vp_attendance_drive_sync_enabled'), 'true');
});
