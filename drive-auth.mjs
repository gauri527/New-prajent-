export function createDriveAccessRequester({
  auth,
  GoogleAuthProvider,
  reauthenticateWithPopup
}) {
  return async function requestDriveAccess() {
    const user = auth.currentUser;
    if (!user) throw new Error('पहले Gmail से लॉगिन करें।');
    const provider = new GoogleAuthProvider();
    provider.addScope('https://www.googleapis.com/auth/drive.file');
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
