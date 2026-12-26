// Board Tab — New versions
// Finds out if GitHub has a newer release, and tells once about each. Also runs in the background, so nothing here may touch a page.
// Showing and installing it is update.js.

import { DB } from '../db/indexeddb.js';
import { notify, openTab } from './alarms.js';

export const REPO = 'fisalawad1995-eng/kira-extension';
export const DAY = 86_400_000;
export const RUNNING = chrome.runtime.getManifest().version;

export const remember = (fields) => DB.settings.update('update', old => ({ ...old, ...fields }));

/** The release that is newer than this Board Tab, or null. Asks GitHub at most once a day, or right away with `now`. */
export async function findUpdate(now = false) {
  const { checked_at = 0 } = (await DB.settings.get('update')) || {};
  if (now || Math.abs(Date.now() - checked_at) > DAY) await remember({ release: await _newestRelease(), checked_at: Date.now() });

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

async function _newestRelease() {
  const res = await ask(`https://api.github.com/repos/${REPO}/releases/latest`, { okWhenMissing: true });
  if (res.status === 404) return null;
  const { tag_name: tag, body } = await res.json();
  const version = /^v?(\d+(?:\.\d+){1,3})$/.exec(tag)?.[1];
  return version ? { version, tag, notes: body || '' } : null;
}

function _isNewer(a, b) {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  const i = [0, 1, 2, 3].find(i => (x[i] || 0) !== (y[i] || 0));
  return i !== undefined && (x[i] || 0) > (y[i] || 0);
}

/** An answer from GitHub, or an error that can be shown as it is. */
export async function ask(url, { signal, okWhenMissing = false } = {}) {
  let res;
  try {
    res = await fetch(url, { signal, cache: 'no-store' });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error('Could not reach GitHub. Check the internet and try again.');
  }
  if (!res.ok && !(okWhenMissing && res.status === 404)) throw new Error(`GitHub did not answer (${res.status}). Try again later.`);
  return res;
}
