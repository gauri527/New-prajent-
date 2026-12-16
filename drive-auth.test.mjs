import test from 'node:test';
import assert from 'node:assert/strict';
import { createDriveAccessRequester } from './drive-auth.mjs';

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
