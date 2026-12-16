import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDriveAccessRequester,
  DRIVE_REDIRECT_PENDING_KEY,
  resolveDriveRedirectAccess
} from './drive-auth.mjs';

test('requests Drive access using the active Firebase user', async () => {
  const user = { uid: 'user-1' };
  let reauthenticatedUser;
  let providerScope;
  class GoogleAuthProvider {
    addScope(scope) {
      providerScope = scope;
    }
    static credentialFromResult() {
      return { accessToken: 'drive-token' };
    }
  }
  const requestDriveAccess = createDriveAccessRequester({
    auth: { currentUser: user },
    GoogleAuthProvider,
    reauthenticateWithPopup: async (activeUser) => {
      reauthenticatedUser = activeUser;
      return { user: activeUser };
    }
  });

  assert.deepEqual(await requestDriveAccess(), {
    accessToken: 'drive-token',
    uid: 'user-1'
  });
  assert.equal(reauthenticatedUser, user);
  assert.equal(providerScope, 'https://www.googleapis.com/auth/drive.file');
});

test('fails clearly when no Firebase user is active', async () => {
  const requestDriveAccess = createDriveAccessRequester({
    auth: { currentUser: null },
    GoogleAuthProvider: class {},
    reauthenticateWithPopup: async () => assert.fail('must not reauthenticate')
  });

  await assert.rejects(requestDriveAccess(), /पहले Gmail से लॉगिन करें/);
});

test('rejects a reauthentication result from another Google account', async () => {
  const requestDriveAccess = createDriveAccessRequester({
    auth: { currentUser: { uid: 'user-1' } },
    GoogleAuthProvider: class {
      addScope() {}
    },
    reauthenticateWithPopup: async () => ({ user: { uid: 'user-2' } })
  });

  await assert.rejects(requestDriveAccess(), /Google account बदल गया/);
});

test('uses redirect authorization on mobile and saves the account for return', async () => {
  const storage = new Map();
  const user = { uid: 'user-1' };
  let reauthenticatedUser;
  const requestDriveAccess = createDriveAccessRequester({
    auth: { currentUser: user },
    GoogleAuthProvider: class {
      addScope() {}
    },
    reauthenticateWithPopup: async () => assert.fail('mobile must use redirect'),
    reauthenticateWithRedirect: async (activeUser) => {
      reauthenticatedUser = activeUser;
    },
    shouldUseRedirect: () => true,
    storage: {
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    }
  });

  assert.deepEqual(await requestDriveAccess(), { redirecting: true, uid: user.uid });
  assert.equal(reauthenticatedUser, user);
  assert.equal(storage.get(DRIVE_REDIRECT_PENDING_KEY), user.uid);
});

test('recovers the Drive token after redirect and clears the pending marker', async () => {
  const storage = new Map([[DRIVE_REDIRECT_PENDING_KEY, 'user-1']]);
  const result = { user: { uid: 'user-1' } };
  class GoogleAuthProvider {
    static credentialFromResult(receivedResult) {
      assert.equal(receivedResult, result);
      return { accessToken: 'redirect-token' };
    }
  }

  assert.deepEqual(await resolveDriveRedirectAccess({
    auth: {},
    GoogleAuthProvider,
    getRedirectResult: async () => result,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      removeItem: (key) => storage.delete(key)
    }
  }), { accessToken: 'redirect-token', uid: 'user-1' });
  assert.equal(storage.has(DRIVE_REDIRECT_PENDING_KEY), false);
});
