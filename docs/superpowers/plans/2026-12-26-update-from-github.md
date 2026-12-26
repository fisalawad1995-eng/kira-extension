# Board Tab 3.1 — update from GitHub Releases

**Goal:** when a new version is released on GitHub, every PC shows it and installs it with one click.

**Approved in chat:** "Build one-click update". Built on `master`. No release is published and nothing is merged to `main` before the user says so.

## Approaches

| Way | Trade-off |
|---|---|
| **One click in Board Tab (picked)** | The page writes the new files into its own folder and restarts. One click per update, the folder is chosen once per PC. |
| Only a message | Less code, but every PC is updated by hand each time. |
| Chrome Web Store | No click at all, but a fee and a review, and not GitHub. |
| Own `.crx` with `update_url` | Chrome allows it only on Linux or by company policy. |

## How it works

1. **Look.** At start, at most once a day, ask `releases/latest` of the repository. The tag is the version (`v3.1.0`); any other tag is ignored. Settings › Updates asks right away.
2. **Tell.** A small box with the version, the release text and *Later* (a day) or *Update now*.
3. **Folder.** The first time the person picks the folder. It is accepted only when a new file in it appears under Board Tab's own address, so a copy elsewhere is refused. The handle is kept in the setting `update_folder`. From the second update on Chrome offers *Allow on every visit*; after that *Update now* is the only click.
4. **Download.** The file list of the tag comes with a checksum for each file. Only changed files are downloaded; each is checked. The version in the new `manifest.json` must be the version of the release. Nothing is written before all of this is right.
5. **Replace and restart.** If writing fails, the old files are put back. Then `chrome.runtime.reload()`. Chrome shows its own new tab page meanwhile; the background turns it back into Board Tab.

Settings `update` and `update_folder` belong to one computer and are not in the backup file. No new permission: both GitHub addresses allow requests from any page.

## Left out

Automatic installing without a click, removing files a new version no longer has (they do no harm), going back to an older version.

## Most likely to bite

- The picked folder is a copy that Chrome does not run. (refused)
- The connection stops halfway, or a file arrives damaged. (nothing is replaced)
- A file is locked while writing. (old files are put back)
- Release text comes from outside. (shown as plain text)
- The release tag and the version in the files differ, which would offer the update forever. (refused)

## 3.2: a notification

**Asked in chat:** "make it send a notification when an update is available".

- The background wakes every hour and runs the same look as the page (`findUpdate` in `modules/release.js`). GitHub is still asked at most once a day; after a failed look the next hour tries again.
- Whoever finds a new version first, page or background, sends the notification. The setting `update.told` keeps it to one for each version.
- A click opens Board Tab with the box, also when *Later* was pressed on the version before.
- No new permission: reminders already use notifications.
- Left out: a switch to turn it off, and a button in the notification that installs right away. Chrome lets only a click inside a page change files.

## 3.3: from `main`, without releases

**Picked in chat:** "Update from main instead". Publishing a release did not work out: it takes a hand-made step on GitHub for every version.

- The look reads the newest commit of `main`, then `manifest.json` and `whats-new.txt` from that commit. A higher version number is an update. The install reads the same commit, so a merge halfway cannot mix two versions.
- Merging a higher version into `main` launches it. The same version number reaches nobody.
- The check "is the version in the files the version of the release" is gone: both come from one commit. This also helps when someone replaced the files by hand and forgot to reload; the update then only restarts.
- 3.1 and 3.2 look for releases and never find this, so those computers need 3.3 by hand once.
