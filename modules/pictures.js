// Board Tab — Pictures
// A small picture of a saved page, kept on this computer under its address. Not part of the backup file: it can be taken again.

const KEY = 'pic:';
const WIDTH = 320;
const HEIGHT = 200;

/** Picture of the page this tab shows now, or null when Chrome does not allow it. */
export async function takePicture(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) return null; // Chrome would take the tab in front of it
    const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const image = await createImageBitmap(await (await fetch(shot)).blob());
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [WIDTH, HEIGHT];
    // Fill the frame from the top of the page
    const scale = Math.max(WIDTH / image.width, HEIGHT / image.height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, (WIDTH - image.width * scale) / 2, 0, image.width * scale, image.height * scale);
    return canvas.toDataURL('image/webp', 0.8);
  } catch {
    return null;
  }
}

export const keepPicture = (url, picture) => chrome.storage.local.set({ [KEY + url]: picture });
export const removePicture = (url) => chrome.storage.local.remove(KEY + url);

/** @returns {Promise<Map<string, string>>} address → picture, only for those that have one */
export async function getPictures(urls) {
  const found = await chrome.storage.local.get(urls.map(url => KEY + url));
  return new Map(Object.entries(found).map(([key, picture]) => [key.slice(KEY.length), picture]));
}

/** Forget pictures no link uses any more. */
export async function cleanPictures(usedUrls) {
  const used = new Set(usedUrls);
  const keys = Object.keys(await chrome.storage.local.get(null));
  await chrome.storage.local.remove(keys.filter(key => key.startsWith(KEY) && !used.has(key.slice(KEY.length))));
}
