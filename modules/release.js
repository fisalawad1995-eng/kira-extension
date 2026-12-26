// Board Tab — New versions
// Finds out if the branch "main" on GitHub has a higher version, and tells once about each. Also runs in the background, so nothing here may touch a page.
// Showing and installing it is update.js.

import { DB } from '../db/indexeddb.js';
import { notify, openTab } from './alarms.js';

const REPO = 'fisalawad1995-eng/kira-extension';
export const API = `https://api.github.com/repos/${REPO}`;
export const RAW = `https://raw.githubusercontent.com/${REPO}`;
export const DAY = 86_400_000;
export const RUNNING = chrome.runtime.getManifest().version;

export const remember = (fields) => DB.settings.update('update', old => ({ ...old, ...fields }));

/** The version that is newer than this Board Tab as { version, commit, notes }, or null. Asks GitHub at most once a day, or right away with `now`. */
export async function findUpdate(now = false) {
  const { checked_at = 0 } = (await DB.settings.get('update')) || {};
  if (now || Math.abs(Date.now() - checked_at) > DAY) await remember({ release: await _newestVersion(), checked_at: Date.now() });

  const { release, told } = await DB.settings.get('update');
  if (!release || !_isNewer(release.version, RUNNING)) return null;
  if (told !== release.version) {
    await remember({ told: release.version });
    notify('update', `Board Tab ${release.version} is ready`, 'Click to see what is new and update.', true);
  }
  return release;
}

/** Runs in the background when the notification is clicked. */
export async function showUpdate() {
  chrome.notifications.clear('update');
  await remember({ later_until: 0 }); // "Later" was about the version before
  await openTab('chrome://newtab/');
}

// Everything is read from one commit, so a change to "main" halfway cannot mix two versions
async function _newestVersion() {
  const { object: { sha: commit } } = await (await ask(`${API}/git/ref/heads/main`)).json();
  const { version } = await (await ask(`${RAW}/${commit}/manifest.json`)).json();
  if (!/^\d+(\.\d+){1,3}$/.test(version) || !_isNewer(version, RUNNING)) return null;
  return { version, commit, notes: await (await ask(`${RAW}/${commit}/whats-new.txt`)).text() };
}

function _isNewer(a, b) {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  const i = [0, 1, 2, 3].find(i => (x[i] || 0) !== (y[i] || 0));
  return i !== undefined && (x[i] || 0) > (y[i] || 0);
}

/** An answer from GitHub, or an error that can be shown as it is. */
export async function ask(url, { signal } = {}) {
  let res;
  try {
    res = await fetch(url, { signal, cache: 'no-store' });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error('Could not reach GitHub. Check the internet and try again.');
  }
  if (!res.ok) throw new Error(`GitHub did not answer (${res.status}). Try again later.`);
  return res;
}
