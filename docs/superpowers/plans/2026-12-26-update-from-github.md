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
