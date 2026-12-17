export const DRIVE_REDIRECT_PENDING_KEY = 'vp_attendance_drive_redirect_pending';
export const CLOUD_SIGN_IN_REDIRECT_PENDING_KEY = 'vp_attendance_cloud_sign_in_redirect_pending';

export function createGoogleSignInRequester({
  auth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  shouldUseRedirect = () => false,
  storage
}) {
  return async function signInWithGoogle() {
    const provider = new GoogleAuthProvider();

    if (shouldUseRedirect()) {
      if (typeof signInWithRedirect !== 'function') {
        throw new Error('इस browser में Google login का redirect उपलब्ध नहीं है।');
      }
      const redirectStorage = storage ?? globalThis.localStorage;
      redirectStorage.setItem(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY, 'true');
      try {
        await signInWithRedirect(auth, provider);
        return { redirecting: true };
      } catch (error) {
        redirectStorage.removeItem(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY);
        throw error;
      }
    }

    try {
      const result = await signInWithPopup(auth, provider);
      return { user: result.user };
    } catch (error) {
      if (error?.code !== 'auth/popup-blocked' || typeof signInWithRedirect !== 'function') {
        throw error;
      }
      const redirectStorage = storage ?? globalThis.localStorage;
      redirectStorage.setItem(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY, 'true');
      try {
        await signInWithRedirect(auth, provider);
        return { redirecting: true };
      } catch (redirectError) {
        redirectStorage.removeItem(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY);
        throw redirectError;
      }
    }
  };
}

export function createDriveAccessRequester({
  auth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  reauthenticateWithRedirect,
  shouldUseRedirect = () => false,
  storage
}) {
  return async function requestDriveAccess() {
    const user = auth.currentUser;
    if (!user) throw new Error('पहले Gmail से लॉगिन करें।');
    const provider = new GoogleAuthProvider();
    provider.addScope('https://www.googleapis.com/auth/drive.file');

    if (shouldUseRedirect()) {
      if (typeof reauthenticateWithRedirect !== 'function') {
        throw new Error('इस browser में Google Drive अनुमति का redirect उपलब्ध नहीं है।');
      }
      const redirectStorage = storage ?? globalThis.localStorage;
      redirectStorage.setItem(DRIVE_REDIRECT_PENDING_KEY, user.uid);
      try {
        await reauthenticateWithRedirect(user, provider);
        return { redirecting: true, uid: user.uid };
      } catch (error) {
        redirectStorage.removeItem(DRIVE_REDIRECT_PENDING_KEY);
        throw error;
      }
    }

    const result = await reauthenticateWithPopup(user, provider);
    if (result.user.uid !== user.uid) {
      throw new Error('Google account बदल गया; Drive sync नहीं जोड़ा गया।');
    }
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Drive access token नहीं मिला। फिर से अनुमति दें।');
    }
    return { accessToken: credential.accessToken, uid: user.uid };
  };
}

export async function resolveDriveRedirectAccess({
  auth,
  GoogleAuthProvider,
  getRedirectResult,
  storage
}) {
  const redirectStorage = storage ?? globalThis.localStorage;
  const expectedUid = redirectStorage.getItem(DRIVE_REDIRECT_PENDING_KEY);
  if (!expectedUid) return null;

  try {
    const result = await getRedirectResult(auth);
    if (!result) throw new Error('Google अनुमति पूरी नहीं हुई; फिर से अनुमति दें।');
    if (result.user.uid !== expectedUid) {
      throw new Error('Google account बदल गया; Drive sync नहीं जोड़ा गया।');
    }
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Drive access token नहीं मिला। फिर से अनुमति दें।');
    }
    return { accessToken: credential.accessToken, uid: expectedUid };
  } finally {
    redirectStorage.removeItem(DRIVE_REDIRECT_PENDING_KEY);
  }
}
