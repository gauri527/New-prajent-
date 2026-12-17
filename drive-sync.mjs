import { DRIVE_REDIRECT_PENDING_KEY } from './drive-auth.mjs';

const ENABLED_KEY = 'vp_attendance_drive_sync_enabled';
const ACCOUNT_KEY = 'vp_attendance_drive_sync_account';
const APP_PROPERTY_KEY = 'vpAttendanceCard';
const APP_PROPERTY_VALUE = 'automaticBackup';
const BACKUP_NAME = 'VP Attendance Card Auto Backup.json';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

const statusElement = document.getElementById('driveAutoSyncStatus');
const toggleButton = document.getElementById('driveAutoSyncBtn');
let enabled = localStorage.getItem(ENABLED_KEY) === 'true';
let accountUid = localStorage.getItem(ACCOUNT_KEY);
let cloudUid = window.attendanceCloudUser?.uid || null;
let pendingRedirectAuthorization = null;
let redirectAuthorizationPending = Boolean(localStorage.getItem(DRIVE_REDIRECT_PENDING_KEY));
let accessToken = null;
let accessTokenExpiresAt = 0;
let saveTimer = null;
let retryTimer = null;
let retryDelay = 1000;
let saving = false;
let saveAgain = false;

function setStatus(message) {
  statusElement.textContent = message;
}

function updateButton() {
  const connected = Boolean(accessToken && cloudUid && cloudUid === accountUid);
  toggleButton.textContent = connected
    ? '⏸️ Google Drive Auto Backup बंद करें'
    : redirectAuthorizationPending
      ? '⏳ Google Drive अनुमति जाँची जा रही है…'
      : enabled
      ? '🔐 Google Drive से फिर जुड़ें'
      : '☁️ Google Drive Auto Backup चालू करें';
  toggleButton.disabled = redirectAuthorizationPending;
}

function clearAccess() {
  accessToken = null;
  accessTokenExpiresAt = 0;
  clearTimeout(retryTimer);
  retryTimer = null;
  updateButton();
}

function requestAuthorization() {
  if (typeof window.attendanceCloud?.requestDriveAccess !== 'function') {
    return Promise.reject(new Error('पहले Gmail से लॉगिन करें और Firebase setup पूरा करें।'));
  }
  return window.attendanceCloud.requestDriveAccess();
}

function completeAuthorization(authorization) {
  if (!cloudUid || authorization.uid !== cloudUid) {
    throw new Error('Gmail और Drive account एक जैसे होने चाहिए।');
  }
  accessToken = authorization.accessToken;
  accessTokenExpiresAt = Date.now() + (50 * 60 * 1000);
  accountUid = authorization.uid;
  enabled = true;
  localStorage.setItem(ENABLED_KEY, 'true');
  localStorage.setItem(ACCOUNT_KEY, accountUid);
  updateButton();
  setStatus('Google Drive जुड़ गया — अतिरिक्त backup शुरू हो रहा है…');
  scheduleSave(0);
}

async function enableOrReconnect() {
  if (!cloudUid) {
    setStatus('पहले इसी Google account से Gmail में लॉगिन करें।');
    return;
  }
  toggleButton.disabled = true;
  setStatus('Google Drive की अनुमति का इंतज़ार है…');
  try {
    const authorization = await requestAuthorization();
    if (authorization.redirecting) {
      redirectAuthorizationPending = true;
      updateButton();
      setStatus('Google अनुमति पूरी करके ऐप पर लौटें; backup अपने-आप शुरू होगा।');
      return;
    }
    completeAuthorization(authorization);
  } catch (error) {
    console.error('Google Drive authorization failed:', error);
    setStatus(`Google Drive नहीं जुड़ा: ${error.message}`);
  } finally {
    toggleButton.disabled = false;
    updateButton();
  }
}

function disableSync() {
  enabled = false;
  localStorage.removeItem(ENABLED_KEY);
  localStorage.removeItem(ACCOUNT_KEY);
  clearTimeout(saveTimer);
  clearTimeout(retryTimer);
  retryTimer = null;
  accountUid = null;
  clearAccess();
  setStatus('Google Drive Auto Backup बंद है।');
}

async function driveRequest(url, options = {}) {
  if (!accessToken || Date.now() >= accessTokenExpiresAt) {
    clearAccess();
    throw new Error('Google अनुमति समाप्त हो गई। फिर से जुड़ने के लिए बटन दबाएँ।');
  }
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...options.headers
    }
  });
  if (!response.ok) {
    const responseBody = await response.json().catch(() => ({}));
    if (response.status === 401) {
      clearAccess();
      throw new Error('Google अनुमति समाप्त हो गई। फिर से जुड़ने के लिए बटन दबाएँ।');
    }
    const error = new Error(responseBody.error?.message || `Google Drive error (${response.status})`);
    error.retryable = response.status === 429 || response.status >= 500;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

async function findBackupFile() {
  const query = `appProperties has { key='${APP_PROPERTY_KEY}' and value='${APP_PROPERTY_VALUE}' } and trashed=false`;
  const parameters = new URLSearchParams({
    q: query,
    pageSize: '10',
    orderBy: 'modifiedTime desc',
    fields: 'files(id,name,modifiedTime)'
  });
  const result = await driveRequest(`${DRIVE_API}?${parameters}`);
  if (!Array.isArray(result.files)) {
    throw new Error('Google Drive ने फ़ाइल सूची का सही जवाब नहीं दिया।');
  }
  return result.files[0] || null;
}

async function uploadLatestState() {
  const state = window.getAttendanceState();
  const metadata = {
    name: BACKUP_NAME,
    mimeType: 'application/json',
    appProperties: {
      [APP_PROPERTY_KEY]: APP_PROPERTY_VALUE
    }
  };
  const existingFile = await findBackupFile();
  const url = existingFile
    ? `${UPLOAD_API}/${encodeURIComponent(existingFile.id)}?uploadType=multipart`
    : `${UPLOAD_API}?uploadType=multipart`;
  const boundary = `attendance_drive_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const body = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(state),
    `\r\n--${boundary}--`
  ].join('');
  await driveRequest(url, {
    method: existingFile ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body
  });
  if (enabled && accessToken) {
    const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    setStatus(`✓ Google Drive पर backup updated (${now})`);
  }
}

async function saveLatestState() {
  if (!enabled || !accessToken || !cloudUid || cloudUid !== accountUid) return;
  if (saving) {
    saveAgain = true;
    return;
  }
  saving = true;
  try {
    do {
      saveAgain = false;
      await uploadLatestState();
    } while (saveAgain && enabled && accessToken);
    retryDelay = 1000;
    clearTimeout(retryTimer);
    retryTimer = null;
  } catch (error) {
    console.error('Google Drive auto-backup failed:', error);
    setStatus(`Drive backup नहीं हुआ: ${error.message}`);
    if (enabled && accessToken && error.retryable !== false) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(saveLatestState, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 60000);
    }
  } finally {
    saving = false;
  }
}

function scheduleSave(delay = 800) {
  if (!enabled || !accessToken || !cloudUid || cloudUid !== accountUid) return;
  clearTimeout(saveTimer);
  clearTimeout(retryTimer);
  retryTimer = null;
  saveTimer = setTimeout(saveLatestState, delay);
}

toggleButton.addEventListener('click', () => {
  if (enabled && accessToken && cloudUid === accountUid) {
    disableSync();
    return;
  }
  enableOrReconnect();
});

window.addEventListener('attendance-state-changed', () => scheduleSave());
window.addEventListener('attendance-cloud-sync-complete', () => scheduleSave());
window.addEventListener('online', () => scheduleSave(0));
window.addEventListener('attendance-cloud-user-changed', (event) => {
  cloudUid = event.detail?.uid || null;
  if (!cloudUid || cloudUid !== accountUid) clearAccess();
  updateButton();
  if (redirectAuthorizationPending && !pendingRedirectAuthorization) {
    setStatus('Google अनुमति पूरी करके ऐप पर लौटें; backup अपने-आप शुरू होगा।');
    return;
  }
  if (pendingRedirectAuthorization) {
    if (!cloudUid) {
      setStatus('Google अनुमति मिल गई — Gmail account की पुष्टि हो रही है…');
      return;
    }
    const authorization = pendingRedirectAuthorization;
    pendingRedirectAuthorization = null;
    try {
      completeAuthorization(authorization);
    } catch (error) {
      console.error('Google Drive authorization failed:', error);
      setStatus(`Google Drive नहीं जुड़ा: ${error.message}`);
    }
    return;
  }
  if (!cloudUid) {
    setStatus(enabled
      ? 'Drive backup रुका है — Gmail account में लॉगिन करें।'
      : 'Firebase मुख्य sync रहेगा; Drive Auto Backup चालू करने के लिए Gmail में लॉगिन करें।');
  } else if (enabled && cloudUid !== accountUid) {
    setStatus('Google account बदल गया है; Drive backup के लिए सही Gmail account से फिर जुड़ें।');
  } else if (enabled && !accessToken) {
    setStatus('Drive Auto Backup सेट है, लेकिन Drive से जुड़ा नहीं है। फिर से अनुमति दें।');
  } else if (enabled && accessToken) {
    scheduleSave(0);
  } else if (!enabled) {
    setStatus('Gmail जुड़ा है — Firebase मुख्य sync रहेगा; Drive Auto Backup वैकल्पिक है।');
  }
});

updateButton();
if (redirectAuthorizationPending) {
  setStatus('Google Drive अनुमति जाँची जा रही है; backup अपने-आप शुरू होगा।');
} else if (enabled) {
  setStatus('Drive Auto Backup सेट है, लेकिन इस browser session में Drive से फिर जुड़ें।');
} else {
  setStatus('Firebase मुख्य sync रहेगा; Drive में नवीनतम अतिरिक्त backup अपने-आप अपडेट होगा।');
}

window.attendanceCloudReady?.then(async () => {
  if (!localStorage.getItem(DRIVE_REDIRECT_PENDING_KEY)) return;
  try {
    const resolveRedirectAccess = window.attendanceCloud?.resolveDriveRedirectAccess;
    if (typeof resolveRedirectAccess !== 'function') {
      throw new Error('Google अनुमति की वापसी पूरी नहीं हुई; फिर से अनुमति दें।');
    }
    const authorization = await resolveRedirectAccess();
    redirectAuthorizationPending = false;
    updateButton();
    if (!authorization) return;
    if (!cloudUid) {
      pendingRedirectAuthorization = authorization;
      setStatus('Google अनुमति मिल गई — Gmail account की पुष्टि हो रही है…');
      return;
    }
    completeAuthorization(authorization);
  } catch (error) {
    redirectAuthorizationPending = false;
    updateButton();
    console.error('Google Drive redirect authorization failed:', error);
    setStatus(`Google Drive नहीं जुड़ा: ${error.message}`);
  }
});

window.attendanceDriveSync = {
  disable: disableSync,
  enable: enableOrReconnect,
  syncNow: saveLatestState
};
