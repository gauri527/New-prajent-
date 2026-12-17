import {
  applyConflictChoice,
  equalAttendanceState,
  mergeAttendanceState
} from './state-merge.mjs';
import {
  createDriveAccessRequester,
  createGoogleSignInRequester,
  CLOUD_SIGN_IN_REDIRECT_PENDING_KEY,
  resolveDriveRedirectAccess
} from './drive-auth.mjs';

const CLOUD_OWNER_KEY = 'vp_attendance_cloud_owner';
const CLOUD_SYNCED_STATE_KEY = 'vp_attendance_cloud_synced_state';
const CLOUD_CONFLICT_KEY = 'vp_attendance_cloud_conflict';
const firebaseConfig = window.firebaseConfig || {};
const cloudStatus = document.getElementById('cloudAccountStatus');
const signInButton = document.getElementById('cloudSignInBtn');
const signOutButton = document.getElementById('cloudSignOutBtn');
let resolveCloudReady;
window.attendanceCloudReady = new Promise((resolve) => {
  resolveCloudReady = resolve;
});
window.attendanceCloudUser = null;

function setCloudStatus(message) {
  cloudStatus.textContent = message;
}

function setAccountUI(user) {
  signInButton.hidden = Boolean(user);
  signOutButton.hidden = !user;
}

function setSyncedStatus(user) {
  setCloudStatus(`✓ ${user.email || 'Google account'} — Cloud से synced`);
}

function readSyncedState(user) {
  if (localStorage.getItem(CLOUD_OWNER_KEY) !== user.uid) return null;
  const raw = localStorage.getItem(CLOUD_SYNCED_STATE_KEY);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    console.error('Could not read the last synced state:', error);
    return null;
  }
}

function storeSyncedState(state, user) {
  localStorage.setItem(CLOUD_OWNER_KEY, user.uid);
  localStorage.setItem(CLOUD_SYNCED_STATE_KEY, JSON.stringify(state));
}

function statesEqual(left, right) {
  return equalAttendanceState(left, right);
}

function announceConflicts(conflict) {
  queueMicrotask(() => {
    window.dispatchEvent(new CustomEvent('attendance-cloud-conflict', {
      detail: { conflicts: conflict.conflicts }
    }));
  });
  setCloudStatus(`⚠️ ${conflict.conflicts.length} बदलावों में टकराव है — कृपया चुनें।`);
}

function restoreCloudState(state) {
  if (state !== null && !globalThis.AttendanceAppState.isValidAttendanceState(state)) {
    setCloudStatus('Cloud backup का format सही नहीं है; local data सुरक्षित है।');
    return false;
  }
  window.dispatchEvent(new CustomEvent('attendance-cloud-restore', { detail: state }));
  return true;
}

const hasFirebaseConfig = ['apiKey', 'authDomain', 'projectId', 'appId']
  .every((key) => typeof firebaseConfig[key] === 'string' && firebaseConfig[key].trim());

if (!hasFirebaseConfig) {
  setCloudStatus('Cloud sync शुरू करने के लिए Firebase config भरें (README देखें)।');
  signInButton.disabled = true;
  signOutButton.hidden = true;
  window.attendanceCloud = {
    signIn: () => setCloudStatus('पहले firebase-config.js में Firebase project details भरें।'),
    signOut: () => {},
    requestDriveAccess: async () => {
      throw new Error('पहले Firebase config और Gmail login पूरा करें।');
    }
  };
  resolveCloudReady();
} else {
  try {
    const [
      { initializeApp },
      {
        getAuth,
        GoogleAuthProvider,
        getRedirectResult,
        onAuthStateChanged,
        reauthenticateWithPopup,
        reauthenticateWithRedirect,
        signInWithPopup,
        signInWithRedirect,
        signOut
      },
      { getFirestore, doc, getDoc, onSnapshot, runTransaction, serverTimestamp }
    ] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js')
    ]);

    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getFirestore(app);
    const signInWithGoogle = createGoogleSignInRequester({
      auth,
      GoogleAuthProvider,
      signInWithPopup,
      signInWithRedirect,
      shouldUseRedirect: () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    });
    const requestDriveAccess = createDriveAccessRequester({
      auth,
      GoogleAuthProvider,
      reauthenticateWithPopup,
      reauthenticateWithRedirect,
      shouldUseRedirect: () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    });
    let activeUser = null;
    let unsubscribeSnapshot = null;
    let saveTimer = null;
    let syncQueue = Promise.resolve();
    let pendingConflict = null;

    async function signIn() {
      try {
        const result = await signInWithGoogle();
        if (result.redirecting) {
          setCloudStatus('Google login पूरा करें; सफल login के बाद app पर लौटेंगे।');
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

    async function syncCurrentState(user) {
      if (activeUser?.uid !== user.uid || pendingConflict) return;

      const localState = window.getAttendanceState();
      const baseState = readSyncedState(user);
      const userDocument = doc(db, 'users', user.uid);
      const result = await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(userDocument);
        const cloudState = snapshot.exists() ? snapshot.data().state : null;

        if (cloudState !== null &&
            !globalThis.AttendanceAppState.isValidAttendanceState(cloudState)) {
          return { invalidRemote: true };
        }

        if (cloudState === null) {
          transaction.set(userDocument, {
            state: localState,
            updatedAt: serverTimestamp()
          });
          return { state: localState, conflicts: [], cloudState: null };
        }

        if (baseState === null) {
          return { state: cloudState, conflicts: [], adoptRemote: true };
        }

        const merged = mergeAttendanceState(baseState, localState, cloudState);
        if (merged.conflicts.length > 0) {
          return {
            state: merged.state,
            conflicts: merged.conflicts,
            cloudState
          };
        }

        if (!statesEqual(merged.state, cloudState)) {
          transaction.set(userDocument, {
            state: merged.state,
            updatedAt: serverTimestamp()
          });
        }
        return { state: merged.state, conflicts: [], cloudState };
      });

      if (activeUser?.uid !== user.uid) return;
      if (result.invalidRemote) {
        setCloudStatus('Cloud backup का format सही नहीं है; local data सुरक्षित है।');
        return;
      }

      if (result.adoptRemote) {
        if (!restoreCloudState(result.state)) return;
        storeSyncedState(result.state, user);
        window.dispatchEvent(new CustomEvent('attendance-cloud-sync-complete', {
          detail: { state: result.state }
        }));
        setSyncedStatus(user);
        return;
      }

      if (result.conflicts.length > 0) {
        if (!statesEqual(window.getAttendanceState(), localState)) {
          setTimeout(() => requestSync(user), 0);
          return;
        }
        pendingConflict = {
          uid: user.uid,
          cloudState: result.cloudState,
          mergedState: result.state,
          conflicts: result.conflicts
        };
        localStorage.setItem(CLOUD_CONFLICT_KEY, JSON.stringify(pendingConflict));
        if (!statesEqual(result.state, localState)) restoreCloudState(result.state);
        announceConflicts(pendingConflict);
        return;
      }

      storeSyncedState(result.state, user);
      if (!statesEqual(window.getAttendanceState(), localState)) {
        setTimeout(() => requestSync(user), 0);
      } else if (!statesEqual(result.state, localState)) {
        restoreCloudState(result.state);
      }
      if (statesEqual(window.getAttendanceState(), result.state)) {
        window.dispatchEvent(new CustomEvent('attendance-cloud-sync-complete', {
          detail: { state: result.state }
        }));
      }
      setSyncedStatus(user);
    }

    function requestSync(user = activeUser) {
      if (!user || activeUser?.uid !== user.uid || pendingConflict) return;
      syncQueue = syncQueue
        .then(() => syncCurrentState(user))
        .catch((error) => {
          console.error('Cloud sync failed:', error);
          setCloudStatus(`Cloud sync में समस्या: ${error.message} — local data सुरक्षित है।`);
        });
      return syncQueue;
    }

    window.attendanceCloud = {
      signIn,
      signOut: signOutFromCloud,
      requestDriveAccess,
      resolveDriveRedirectAccess: () => resolveDriveRedirectAccess({
        auth,
        GoogleAuthProvider,
        getRedirectResult
      }),
      resolveConflicts(choices) {
        if (!pendingConflict || activeUser?.uid !== pendingConflict.uid) return;
        const conflict = pendingConflict;
        const state = window.getAttendanceState();
        conflict.conflicts.forEach((item, index) => {
          const selected = choices[index] === 'remote' ? item.remote : item.local;
          applyConflictChoice(state, item, selected);
        });
        storeSyncedState(conflict.cloudState, activeUser);
        pendingConflict = null;
        localStorage.removeItem(CLOUD_CONFLICT_KEY);
        restoreCloudState(state);
        setCloudStatus('चुने गए बदलाव Cloud में sync हो रहे हैं…');
        requestSync();
      }
    };
    onAuthStateChanged(auth, async (user) => {
      clearTimeout(saveTimer);
      if (unsubscribeSnapshot) {
        unsubscribeSnapshot();
        unsubscribeSnapshot = null;
      }
      activeUser = user;
      pendingConflict = null;
      setAccountUI(user);
      window.attendanceCloudUser = user
        ? { uid: user.uid, email: user.email || '' }
        : null;
      window.dispatchEvent(new CustomEvent('attendance-cloud-user-changed', {
        detail: window.attendanceCloudUser
      }));
      resolveCloudReady();

      if (!user) {
        localStorage.removeItem(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY);
        setCloudStatus('लॉगिन नहीं है — डेटा इस डिवाइस पर ही सेव होगा।');
        return;
      }

      localStorage.removeItem(CLOUD_SIGN_IN_REDIRECT_PENDING_KEY);
      setCloudStatus(`${user.email || 'Google account'}: Cloud data जाँच रहे हैं…`);
      const userDocument = doc(db, 'users', user.uid);

      try {
        const savedConflict = localStorage.getItem(CLOUD_CONFLICT_KEY);
        if (savedConflict) {
          try {
            const parsedConflict = JSON.parse(savedConflict);
            if (parsedConflict.uid === user.uid && Array.isArray(parsedConflict.conflicts)) {
              pendingConflict = parsedConflict;
              if (parsedConflict.mergedState) restoreCloudState(parsedConflict.mergedState);
              announceConflicts(pendingConflict);
            }
          } catch (error) {
            console.error('Could not restore pending cloud conflicts:', error);
            localStorage.removeItem(CLOUD_CONFLICT_KEY);
          }
        }

        if (!pendingConflict) {
          const snapshot = await getDoc(userDocument);
          if (activeUser?.uid !== user.uid) return;
          if (snapshot.exists()) {
            const cloudState = snapshot.data().state;
            const baseState = readSyncedState(user);
            const hasUnsyncedLocalChanges = baseState !== null &&
              !statesEqual(window.getAttendanceState(), baseState);
            if (hasUnsyncedLocalChanges) {
              await requestSync(user);
            } else {
              if (!restoreCloudState(cloudState)) return;
              storeSyncedState(cloudState, user);
              window.dispatchEvent(new CustomEvent('attendance-cloud-sync-complete', {
                detail: { state: cloudState }
              }));
              setSyncedStatus(user);
            }
          } else {
            const previousOwner = localStorage.getItem(CLOUD_OWNER_KEY);
            if (previousOwner && previousOwner !== user.uid) {
              restoreCloudState(null);
            }
            localStorage.removeItem(CLOUD_SYNCED_STATE_KEY);
            localStorage.setItem(CLOUD_OWNER_KEY, user.uid);
            await requestSync(user);
          }
        }

        if (activeUser?.uid !== user.uid) return;
        unsubscribeSnapshot = onSnapshot(userDocument, (updatedSnapshot) => {
          if (!updatedSnapshot.exists() || updatedSnapshot.metadata.hasPendingWrites) return;
          const updatedState = updatedSnapshot.data().state;
          if (pendingConflict) return;
          const baseState = readSyncedState(user);
          const localState = window.getAttendanceState();
          if (baseState !== null && statesEqual(updatedState, baseState)) return;
          if (baseState !== null && statesEqual(localState, baseState)) {
            if (restoreCloudState(updatedState)) {
              storeSyncedState(updatedState, user);
              window.dispatchEvent(new CustomEvent('attendance-cloud-sync-complete', {
                detail: { state: updatedState }
              }));
              setSyncedStatus(user);
            }
          } else {
            requestSync(user);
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

    window.addEventListener('attendance-state-changed', () => {
      if (!activeUser || pendingConflict) return;
      clearTimeout(saveTimer);
      const user = activeUser;
      saveTimer = setTimeout(() => requestSync(user), 500);
    });

    window.addEventListener('online', () => {
      if (activeUser) requestSync(activeUser);
    });

    window.addEventListener('attendance-cloud-conflict-resolved', () => {
      const dialog = document.getElementById('cloudConflictDialog');
      if (dialog?.open) dialog.close();
    });

    window.addEventListener('attendance-cloud-conflict', (event) => {
      const dialog = document.getElementById('cloudConflictDialog');
      const list = document.getElementById('cloudConflictList');
      const count = document.getElementById('cloudConflictCount');
      if (!dialog || !list || !count) return;

      const describePath = (path) => {
        const fieldNames = {
          st: 'हाजिरी',
          at: 'ओवरटाइम',
          upad: 'उपादेयता',
          sign: 'हस्ताक्षर',
          rate: 'दैनिक दर',
          otRate: 'ओवरटाइम दर',
          workerSign: 'कर्मचारी हस्ताक्षर',
          name: 'नाम',
          card: 'ID',
          address: 'पता'
        };
        if (path[0] === 'records') {
          const recordKey = path[1] || '';
          const separator = recordKey.lastIndexOf('_');
          const workerId = separator < 0 ? recordKey : recordKey.slice(0, separator);
          const month = separator < 0 ? '' : recordKey.slice(separator + 1);
          const day = path[2] === 'rows' && /^\d+$/.test(path[3] || '')
            ? ` · दिन ${Number(path[3]) + 1}`
            : '';
          const field = fieldNames[path[path.length - 1]] || path[path.length - 1];
          return `कर्मचारी ${workerId}${month ? ` · ${month}` : ''}${day} · ${field}`;
        }
        return path.map((part) => fieldNames[part] || part).join(' · ');
      };

      list.replaceChildren();
      count.textContent = `${event.detail.conflicts.length} जगहों पर दोनों डिवाइसों ने अलग बदलाव किए हैं। हर बदलाव के लिए रखें कि इस डिवाइस का मान चाहिए या Cloud वाला।`;
      event.detail.conflicts.forEach((conflict, index) => {
        const item = document.createElement('section');
        item.className = 'cloud-conflict-item';
        const title = document.createElement('strong');
        title.textContent = describePath(conflict.path);
        item.append(title);
        for (const [source, label, value] of [
          ['local', 'इस डिवाइस का बदलाव', conflict.local],
          ['remote', 'Cloud का बदलाव', conflict.remote]
        ]) {
          const option = document.createElement('label');
          option.className = 'cloud-conflict-option';
          const input = document.createElement('input');
          input.type = 'radio';
          input.name = `cloud-conflict-${index}`;
          input.value = source;
          input.checked = source === 'local';
          const valueText = !value.exists
            ? 'मिटाया गया'
            : value.value === null
              ? 'खाली'
              : typeof value.value === 'object'
                ? JSON.stringify(value.value)
                : String(value.value);
          const description = document.createElement('span');
          description.textContent = `${label}: ${valueText}`;
          option.append(input, description);
          item.append(option);
        }
        list.append(item);
      });
      if (!dialog.open) dialog.showModal();
    });

    document.getElementById('cloudConflictApplyBtn')?.addEventListener('click', () => {
      const list = document.getElementById('cloudConflictList');
      const choices = Array.from(list.querySelectorAll('.cloud-conflict-item'), (item) =>
        item.querySelector('input:checked')?.value || 'local'
      );
      window.attendanceCloud.resolveConflicts(choices);
      window.dispatchEvent(new CustomEvent('attendance-cloud-conflict-resolved'));
    });
  } catch (error) {
    console.error('Firebase initialization failed:', error);
    signInButton.disabled = true;
    setCloudStatus(`Firebase शुरू नहीं हुआ: ${error.message}`);
    resolveCloudReady();
  }
}
