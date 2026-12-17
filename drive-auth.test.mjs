import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDriveAccessRequester,
  createGoogleSignInRequester,
  CLOUD_SIGN_IN_REDIRECT_PENDING_KEY,
  DRIVE_REDIRECT_PENDING_KEY,
  resolveDriveRedirectAccess
} from './drive-auth.mjs';

test('uses redirect for Gmail login on mobile and clears the pending marker on failure', async () => {
  const storage = new Map();
  let provider;
  class GoogleAuthProvider {
    constructor() {
      provider = this;
    }
  }

  const signIn = createGoogleSignInRequester({
    auth: {},
    GoogleAuthProvider,
    signInWithPopup: async () => assert.fail('mobile must use redirect'),
    signInWithRedirect: async (auth, receivedProvider) => {
      assert.equal(receivedProvider, provider);
    },
    shouldUseRedirect: () => true,
    storage: {
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    }
  });

  assert.deepEqual(await signIn(), { redirecting: true });
  assert.equal(storage.get(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY), 'true');

  const failingSignIn = createGoogleSignInRequester({
    auth: {},
    GoogleAuthProvider,
    signInWithPopup: async () => assert.fail('mobile must use redirect'),
    signInWithRedirect: async () => {
      throw new Error('redirect failed');
    },
    shouldUseRedirect: () => true,
    storage: {
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    }
  });

  await assert.rejects(failingSignIn(), /redirect failed/);
});

test('falls back from a blocked popup to redirect login', async () => {
  const storage = new Map();
  let redirectStarted = false;
  class GoogleAuthProvider {}

  const signIn = createGoogleSignInRequester({
    auth: {},
    GoogleAuthProvider,
    signInWithPopup: async () => {
      const error = new Error('Popup blocked');
      error.code = 'auth/popup-blocked';
      throw error;
    },
    signInWithRedirect: async () => {
      redirectStarted = true;
    },
    storage: {
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    }
  });

  assert.deepEqual(await signIn(), { redirecting: true });
  assert.equal(redirectStarted, true);
  assert.equal(storage.get(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY), 'true');
});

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
