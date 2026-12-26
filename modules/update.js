// Board Tab — Updates
// A release on GitHub whose tag is a version number is an update. Board Tab looks once a day and installs only after a click:
// it writes the new files into its own folder and restarts. Boards are not in that folder, so they stay as they are.

import { DB } from '../db/indexeddb.js';
import { openReview } from './review.js';
import { say } from './undo.js';

const REPO = 'fisalawad1995-eng/kira-extension';
const DAY = 86_400_000;
const NOT_THE_APP = /^(docs|tests)\/|(^|\/)\./; // files of the project that are not needed to run
const { name: NAME, version: RUNNING } = chrome.runtime.getManifest();

const _box = document.getElementById('update-box');

/** Look for an update: at most once a day, or right away when someone asked, who then always gets an answer. */
export async function checkForUpdate(asked = false) {
  const { ran, checked_at = 0 } = (await DB.settings.get('update')) || {};
  if (ran !== RUNNING) {
    await _remember({ ran: RUNNING });
    if (ran) say(`Board Tab is now version ${RUNNING}`);
  }
  if (asked || Math.abs(Date.now() - checked_at) > DAY) {
    try {
      await _remember({ release: await _newestRelease(), checked_at: Date.now() });
    } catch (err) {
      if (asked) say(`Could not look for updates: ${err.message}`);
      return;
    }
  }
  const { release, later_until = 0 } = await DB.settings.get('update');
  const isNew = !!release && _isNewer(release.version, RUNNING);
  if (asked && !isNew) say(`Version ${RUNNING} is the newest one.`);
  _box.classList.toggle('hidden', !isNew || (!asked && Date.now() < later_until));
  if (!isNew) return;

  _box.querySelector('h3').textContent = `Board Tab ${release.version} is ready`;
  _box.querySelector('p').textContent = release.notes;
  const [later, now] = _box.querySelectorAll('button');
  later.onclick = () => { _box.classList.add('hidden'); _remember({ later_until: Date.now() + DAY }); };
  now.onclick = async () => openReview(await _step(release));
}

const _remember = (fields) => DB.settings.update('update', old => ({ ...old, ...fields }));

async function _newestRelease() {
  const res = await _get(`https://api.github.com/repos/${REPO}/releases/latest`, { okWhenMissing: true });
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

async function _get(url, { signal, okWhenMissing = false } = {}) {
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

// ─────────────────────────────────────────────
// Install
// ─────────────────────────────────────────────

/** The window that installs. After a problem it says what happened and can be tried again. */
async function _step(release, problem = '') {
  const folder = await DB.settings.get('update_folder');
  const hint = folder
    ? 'If Chrome asks, choose “Allow on every visit”, then it does not ask again. Your boards stay as they are.'
    : 'Choose the folder on this computer that Board Tab runs from, and allow Chrome to change it. You do this once. Your boards stay as they are.';
  return {
    title: `Update to Board Tab ${release.version}`,
    hint: problem || hint,
    applyLabel: folder ? 'Update' : 'Choose Folder',
    closeLabel: 'Later',
    runNow: !!folder && !problem,
    onApply: async (_, run) => {
      try {
        await _install(release, await _openFolder(folder), run);
      } catch (err) {
        return _step(release, err.message);
      }
    }
  };
}

async function _openFolder(known) {
  if (known) {
    if (await known.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('Chrome needs your permission to change the files. Try again and choose Allow.');
    if (await _isRunningFrom(known)) return known;
    await DB.settings.set('update_folder', null);
    throw new Error('The Board Tab folder is not there any more. Choose it again.');
  }
  let folder;
  try {
    folder = await showDirectoryPicker({ id: 'board-tab', mode: 'readwrite' });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('No folder was chosen. Nothing has changed.');
    throw err;
  }
  if (!await _isRunningFrom(folder)) {
    throw new Error('This is not the folder Chrome runs Board Tab from. To see the right one, open chrome://extensions, press Details on Board Tab and look at “Source”.');
  }
  await DB.settings.set('update_folder', folder);
  return folder;
}

/** Only in the folder Chrome runs us from does a new file show up under our own address. A copy looks the same otherwise. */
async function _isRunningFrom(folder) {
  const manifest = await _read(folder, 'manifest.json').catch(() => null);
  if (!manifest || !new TextDecoder().decode(manifest).includes(`"${NAME}"`)) return false; // write nothing into other folders
  const name = `update-check-${crypto.randomUUID()}.txt`;
  await _write(folder, name, 'Board Tab looks for its own folder. This file can be deleted.');
  try {
    return await fetch(chrome.runtime.getURL(name)).then(res => res.ok, () => false);
  } finally {
    await folder.removeEntry(name);
  }
}

async function _install({ version, tag }, folder, { signal, progress }) {
  progress('Looking at the new version…');
  const ref = encodeURIComponent(tag);
  const { tree } = await (await _get(`https://api.github.com/repos/${REPO}/git/trees/${ref}?recursive=1`, { signal })).json();

  // Everything is here and checked before the first file is replaced
  const changes = [];
  for (const { path, type, sha } of tree) {
    if (type !== 'blob' || NOT_THE_APP.test(path)) continue;
    const old = await _read(folder, path);
    if (old && await _gitHash(old) === sha) continue;
    progress(`Downloading ${path}…`);
    const url = `https://raw.githubusercontent.com/${REPO}/${ref}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const data = await (await _get(url, { signal })).arrayBuffer();
    if (await _gitHash(data) !== sha) throw new Error('A file did not arrive as it should. Nothing has changed, try again.');
    changes.push({ path, old, data });
  }
  const manifest = changes.find(c => c.path === 'manifest.json');
  if (!manifest || JSON.parse(new TextDecoder().decode(manifest.data)).version !== version) {
    throw new Error('This update is not complete on GitHub yet. Nothing has changed, try again later.');
  }
  signal.throwIfAborted();

  progress('Replacing the files. Keep this tab open…');
  try {
    for (const { path, data } of changes) await _write(folder, path, data);
  } catch (err) {
    for (const { path, old } of changes) if (old) await _write(folder, path, old).catch(() => {});
    throw new Error(`The files could not be replaced, so the old version is back. ${err.message}`);
  }
  // shortcut: files that a new version no longer has stay in the folder, remove them once one of them does harm
  progress('Restarting…');
  chrome.runtime.reload();
  await new Promise(() => {}); // this page ends here
}

async function _gitHash(data) {
  const blob = new Blob([`blob ${data.byteLength}\0`, data]);
  const hash = await crypto.subtle.digest('SHA-1', await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

async function _file(folder, path, create) {
  const parts = path.split('/');
  const name = parts.pop();
  for (const part of parts) folder = await folder.getDirectoryHandle(part, { create });
  return folder.getFileHandle(name, { create });
}

/** The bytes of a file, or null when it is not there. */
async function _read(folder, path) {
  try {
    return await (await (await _file(folder, path, false)).getFile()).arrayBuffer();
  } catch (err) {
    if (err.name === 'NotFoundError') return null;
    throw err;
  }
}

async function _write(folder, path, data) {
  const out = await (await _file(folder, path, true)).createWritable();
  await out.write(data);
  await out.close();
}
