const CLOUD_OWNER_KEY = 'vp_attendance_cloud_owner';
const CLOUD_SYNCED_STATE_KEY = 'vp_attendance_cloud_synced_state';
const firebaseConfig = window.firebaseConfig || {};
const cloudStatus = document.getElementById('cloudAccountStatus');
const signInButton = document.getElementById('cloudSignInBtn');
const signOutButton = document.getElementById('cloudSignOutBtn');

function setCloudStatus(message) {
  cloudStatus.textContent = message;
}

function setAccountUI(user) {
  signInButton.hidden = Boolean(user);
  signOutButton.hidden = !user;
}

const hasFirebaseConfig = ['apiKey', 'authDomain', 'projectId', 'appId']
  .every((key) => typeof firebaseConfig[key] === 'string' && firebaseConfig[key].trim());

if (!hasFirebaseConfig) {
  setCloudStatus('Cloud sync शुरू करने के लिए Firebase config भरें (README देखें)।');
  signInButton.disabled = true;
  signOutButton.hidden = true;
  window.attendanceCloud = {
    signIn: () => setCloudStatus('पहले firebase-config.js में Firebase project details भरें।'),
    signOut: () => {}
  };
} else {
  try {
    const [
      { initializeApp },
      {
        getAuth,
        GoogleAuthProvider,
        getRedirectResult,
        onAuthStateChanged,
        signInWithPopup,
        signInWithRedirect,
        signOut
      },
      { getFirestore, doc, getDoc, onSnapshot, serverTimestamp, setDoc }
    ] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js')
    ]);

    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getFirestore(app);
    let activeUser = null;
    let unsubscribeSnapshot = null;
    let saveTimer = null;

    getRedirectResult(auth).catch((error) => {
      console.error('Google redirect sign-in failed:', error);
      setCloudStatus(`लॉगिन नहीं हो सका: ${error.message}`);
    });

    async function signIn() {
      try {
        const provider = new GoogleAuthProvider();
        const useRedirect = window.matchMedia('(display-mode: standalone)').matches ||
          window.navigator.standalone === true ||
          window.matchMedia('(max-width: 700px)').matches;
        if (useRedirect) {
          await signInWithRedirect(auth, provider);
        } else {
          await signInWithPopup(auth, provider);
        }
      } catch (error) {
        console.error('Google sign-in failed:', error);
        setCloudStatus(`लॉगिन नहीं हो सका: ${error.message}`);
      }
    }

    async function signOutFromCloud() {
      try {
        await signOut(auth);
      } catch (error) {
        console.error('Sign-out failed:', error);
        setCloudStatus(`लॉग आउट नहीं हो सका: ${error.message}`);
      }
    }

    function restoreCloudState(state) {
      if (state !== null &&
          (!state || typeof state !== 'object' || !Array.isArray(state.workers))) {
        setCloudStatus('Cloud backup का format सही नहीं है; local data सुरक्षित है।');
        return false;
      }
      window.dispatchEvent(new CustomEvent('attendance-cloud-restore', { detail: state }));
      return true;
    }

    async function saveCloudState(state, user) {
      const userDocument = doc(db, 'users', user.uid);
      await setDoc(userDocument, { state, updatedAt: serverTimestamp() });
      localStorage.setItem(CLOUD_OWNER_KEY, user.uid);
      localStorage.setItem(CLOUD_SYNCED_STATE_KEY, JSON.stringify(state));
      setCloudStatus(`✓ ${user.email || 'Google account'} — Cloud में सुरक्षित`);
    }

    onAuthStateChanged(auth, async (user) => {
      clearTimeout(saveTimer);
      if (unsubscribeSnapshot) {
        unsubscribeSnapshot();
        unsubscribeSnapshot = null;
      }
      activeUser = user;
      setAccountUI(user);

      if (!user) {
        setCloudStatus('लॉगिन नहीं है — डेटा इस डिवाइस पर ही सेव होगा।');
        return;
      }

      setCloudStatus(`${user.email || 'Google account'}: Cloud data जाँच रहे हैं…`);
      const userDocument = doc(db, 'users', user.uid);

      try {
        const snapshot = await getDoc(userDocument);
        if (snapshot.exists()) {
          const cloudState = snapshot.data().state;
          const previousOwner = localStorage.getItem(CLOUD_OWNER_KEY);
          const lastSyncedState = localStorage.getItem(CLOUD_SYNCED_STATE_KEY);
          const localState = window.getAttendanceState();
          const hasUnsyncedLocalChanges = previousOwner === user.uid &&
            lastSyncedState !== null &&
            JSON.stringify(localState) !== lastSyncedState;
          if (hasUnsyncedLocalChanges) {
            await saveCloudState(localState, user);
          } else {
            if (!restoreCloudState(cloudState)) return;
            localStorage.setItem(CLOUD_OWNER_KEY, user.uid);
            localStorage.setItem(CLOUD_SYNCED_STATE_KEY, JSON.stringify(cloudState));
          }
        } else {
          const previousOwner = localStorage.getItem(CLOUD_OWNER_KEY);
          if (previousOwner && previousOwner !== user.uid) {
            restoreCloudState(null);
          }
          await saveCloudState(window.getAttendanceState(), user);
        }

        unsubscribeSnapshot = onSnapshot(userDocument, (updatedSnapshot) => {
          if (!updatedSnapshot.exists() || updatedSnapshot.metadata.hasPendingWrites) return;
          const updatedState = updatedSnapshot.data().state;
          if (restoreCloudState(updatedState)) {
            localStorage.setItem(CLOUD_OWNER_KEY, user.uid);
            localStorage.setItem(CLOUD_SYNCED_STATE_KEY, JSON.stringify(updatedState));
            setCloudStatus(`✓ ${user.email || 'Google account'} — Cloud से synced`);
          }
        }, (error) => {
          console.error('Cloud sync listener failed:', error);
          setCloudStatus(`Cloud sync में समस्या: ${error.message}`);
        });
      } catch (error) {
        console.error('Cloud data load failed:', error);
        setCloudStatus(`Cloud data नहीं खुला: ${error.message} — local data सुरक्षित है।`);
      }
    });

    window.addEventListener('attendance-state-changed', (event) => {
      if (!activeUser) return;
      clearTimeout(saveTimer);
      const state = event.detail;
      const user = activeUser;
      saveTimer = setTimeout(() => {
        saveCloudState(state, user).catch((error) => {
          console.error('Cloud save failed:', error);
          setCloudStatus(`Cloud में save नहीं हुआ: ${error.message} — local data सुरक्षित है।`);
        });
      }, 500);
    });

    window.addEventListener('online', () => {
      if (!activeUser) return;
      saveCloudState(window.getAttendanceState(), activeUser).catch((error) => {
        console.error('Cloud sync retry failed:', error);
        setCloudStatus(`Cloud sync फिर शुरू नहीं हुआ: ${error.message}`);
      });
    });

    window.attendanceCloud = { signIn, signOut: signOutFromCloud };
    setCloudStatus('Firebase तैयार है — Gmail से लॉगिन करें।');
  } catch (error) {
    console.error('Firebase initialization failed:', error);
    signInButton.disabled = true;
    setCloudStatus(`Firebase शुरू नहीं हुआ: ${error.message}`);
  }
}
