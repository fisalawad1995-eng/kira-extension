# Board Tab (Kira Extension)

Your new tab as a visual bookmark workspace. This guide covers every feature.

**Install on a computer:** [download Board Tab](https://github.com/fisalawad1995-eng/kira-extension/archive/refs/heads/main.zip) and unzip it to a folder that can stay there. Open `chrome://extensions`, turn on *Developer mode*, press *Load unpacked* and pick the folder with `manifest.json` in it.

**Update:** Board Tab tells you when there is a new version. Press *Update now*. (Versions before 3.3 cannot do this yet: replace the files in the folder once by hand and press the reload arrow in `chrome://extensions`. Never press *Remove*, that deletes your boards.)

**Run the tests:** `node --test tests/extension.test.js` (needs [Playwright](https://playwright.dev) with Chromium).

---

## New in 3.3

- **Updates come straight from `main`.** No release on GitHub is needed any more.

**Launch an update for all computers:** put the new version on `main` with a higher `"version"` in `manifest.json`, and write what is new in `whats-new.txt` (people see this text). That is all: **merging it is launching it.** Computers notice it within about a day, or right away with *Settings › Updates*. A change on `main` with the same version number reaches nobody. The repository has to stay public.

---

## New in 3.2

- **A notification when an update is ready**, also when no Board Tab is open. It comes once for each new version. Click it to open Board Tab, see what is new and update. Chrome has to be running, and notifications for Chrome have to be allowed on the computer.
- **One *Settings* button** at the bottom left, with all settings in one panel. New in there: the workspace layout (it had its own round button at the bottom right), the 24-hour clock and the weather city. Clicking the clock or the weather in the top bar still works.

---

## New in 3.1

- **Updates from GitHub with one click.** Once a day Board Tab asks GitHub if there is a new version and shows what is new. *Update now* downloads the changed files, checks them, replaces them and restarts. *Later* hides it for a day. *Settings › Updates* checks right away.
  - The first time on each computer you choose the Board Tab folder and press *Allow*. The next time choose *Allow on every visit*, then Chrome does not ask again.
  - If the internet stops or a file is damaged, nothing is replaced. Boards, links and settings are not in that folder and stay as they are.
  - Asking GitHub sends nothing about you or your links.

---

## New in 3.0

- **A guide you can try**: a short tour points at the real buttons and moves on when you have tried them. Press `?` (or the **?** button) to see it again.
- **Undo instead of questions**: deleting, moving, sorting, tagging and tidying happen at once, with an *Undo* button. `Ctrl+Z` takes back the last 20 actions of the page you are on. Only things that cannot be undone still ask first.
- **Live cards** (*+ Card*): a to-do list, a sticky note, a focus timer and a countdown that sit between your boards. The timer rings even when Board Tab is closed.
- **Today card**: your reminders, open tasks, most used links, and links you have not opened for 90 days, one at a time, to keep, move or trash. It comes by itself once; delete it if you do not want it.
- **Reminders**: right-click a link › *Remind Me…*. Chrome shows a message at that time. If Chrome was closed, it comes when Chrome opens again. The reminder is done once you open the link.
- **Picture boards**: board menu `⋯` › *Show as Pictures*. The save popup takes a small picture of the page (untick *Keep a small picture of the page* to skip it). Links saved earlier show their icon.
- **Side panel**: your boards beside any page. Open it from the save popup, from the right-click menu of a page, or with `Ctrl+K`. Save the page with one click, search, and open links.
- **Tab groups**: board menu › *Open as Tab Group*, and *Stash Tabs* can save one tab group.
- **Two more AI skills**, with the same model and the same rules as in 2.1 (nothing leaves your computer):
  - *Ask Board Tab* (`Ctrl+K`): type what you want, like `find the bread recipe` or `move video links to Play`. You see the list first and tick what should happen.
  - *Suggest tags for "board" with AI* (`Ctrl+K`, then `>suggest`): up to 3 tags for each link without one.

**New permissions, and why:** *alarms* and *notifications* for timers and reminders, *sidePanel* for the side panel, *tabGroups* for tab groups. For reminders to show, your computer's own notification settings must allow Chrome.

**What stays on your computer:** pictures, and the count of how often you open a link. Neither is in the backup file.

---

## New in 2.1

- **Your bookmarks are safer**
  - *Hide Folder* on a Chrome folder board only hides it. Nothing in Chrome is deleted. Bring it back with *Settings › Restore Hidden Folders*.
  - Deleted pages go to Trash with their links, like boards do.
  - A restored link whose board is gone appears on a *Recovered* board.
  - *Settings › Backup* saves all boards, links, notes and settings to one file and restores them. Chrome's own bookmarks are not in the file.
- **Notes and tags on boards**: links show their note and `#tags`, and search finds both. Right-click a link › *Edit note & tags*.
- **Select many links**: hover a link and tick its box, then click more links (`Shift+Click` for a range). Open, move, tag or delete them together. `Esc` cancels.
- **New `Ctrl+K` commands**: *Find Duplicate Links*, *Find Dead Links*, *Backup Now*, and *Sort "board" by name / newest*. *Find Dead Links* asks for permission to visit your links and gives it back when it is done.
- **AI skills**, using the model built into Chrome. It runs on your computer: no key, no cost, and nothing is sent out.
  - *Sort "board" with AI* (`Ctrl+K`, then type `>sort`) suggests a better board for each link. You check the list first, nothing moves until you agree, and you can undo it.
  - *Summarize this page* (save popup › *Add note & tags*) writes a short summary into the note. You can undo it.
  - Needs desktop Chrome, 22 GB of free disk space, and 16 GB of memory or a graphics card with more than 4 GB. Chrome downloads the model the first time. Summaries work for pages in English, Spanish, Japanese, German and French.
- **Daily fixes**: boards stay on the page you opened, popup saves appear right away, new boards open in free space, and Chrome import includes links that are not in a folder.

Notes, tags, selecting and the `Ctrl+K` clean-up commands work on boards you made. Chrome folder boards show Chrome's own bookmarks, which cannot store notes.

---

## 1. Supercharged Quick Save Popup (`Alt+Shift+S`)

The extension popup has been redesigned into an intelligent bookmarking and session-stashing cockpit.

```
┌────────────────────────────────────────────────────────────┐
│ [Favicon]  [ ✎ Rename: Weekly Team Report               ]  │
│            https://docs.example.com/report/...             │
├────────────────────────────────────────────────────────────┤
│ Save to Board: [ Work ▾ ]       ✨ Suggested for this site  │
│ Page:          [ General ▾ ]                               │
│                                                            │
│ › Add note & tags   (with ✨ Summarize this page)           │
│ ⚠ Already saved in Work › General    [Open] [Move here]   │
│                                                            │
│ [x] Close this tab after saving                            │
│ [         Save (Enter)         ]  [     Cancel (Esc)     ] │
├────────────────────────────────────────────────────────────┤
│ ⚡ Stash: [ All tabs in this window ▾ ] [ Stash Button ]   │
│ [x] Close stashed tabs                                     │
└────────────────────────────────────────────────────────────┘
```

### Key Capabilities
- **Inline Bookmark Renaming**:
  - The bookmark title is displayed in a dedicated input box featuring a `✎ Rename` badge.
  - Clicking the title field automatically selects the entire text for instant replacement.
- **Smart Board & Page Memory**:
  - Remembers where you save specific domains. Visiting a site previously saved to a board automatically preselects that board with a `✨ Suggested for [domain]` badge.
  - Automatically falls back to boards containing bookmarks from the same domain, or your most recently used board.
- **Inline Board & Page Creation**:
  - Select `＋ New board…` or `＋ New page…` directly from the dropdowns to create targets without opening the new tab page.
- **Cross-Board Duplicate Detection**:
  - Scans all boards and pages for existing matches of the current URL.
  - Shows where the link already lives and provides a **Move here** button to transfer it instantly.
- **Notes & Tagging**:
  - Expandable **Add note & tags** section supporting notes up to 500 characters and `#tags` (e.g., `#dev #docs`).
  - Find them again with keyword search, or type `#tag` in the search box at the top.
- **Declutter Toggle**:
  - Optional `"Close this tab after saving"` checkbox that remembers your preference.
- **Multi-Scope Tab Stashing**:
  - Stash tabs directly from the popup with 4 flexible scope options:
    1. *All tabs in this window*
    2. *Tabs to the right*
    3. *Selected (highlighted) tabs*
    4. *All windows*
  - Automatically filters out internal browser URLs and pinned tabs.
- **Undo Safety Net & Countdown**:
  - Shows a confirmation card with a 3.5-second progress countdown.
  - Provides an **↶ Undo** button (`Ctrl+Z`) that rolls back saved bookmarks, created boards, and prevents tab closure.
- **Keyboard Navigation**:
  - `Enter`: Save
  - `Esc`: Cancel / Close
  - `Alt + ↑ / ↓`: Cycle through boards
  - `Ctrl + Z`: Undo save (during countdown)
  - `Alt + Shift + S`: Global browser hotkey to trigger the popup on any tab

---

## 2. In-Place Bookmark Renaming Across All Boards

Any bookmark saved on the new tab page can now be edited on the fly without deleting and recreating it.

- **Hover `✎` Button**: Hovering over any bookmark item reveals a rename button beside the delete icon.
- **Double-Click to Edit**: Double-clicking a bookmark title directly transforms the label into an inline text input.
- **Right-Click Context Menu**: Right-clicking any bookmark row provides a `✎ Rename` option.
- **Universal Support**: Works seamlessly on both **Custom Boards** (stored in IndexedDB) and **Native Chrome Bookmark Folders** (synced via `chrome.bookmarks.update`).
- **Live Search Index Synchronization**: Editing a bookmark immediately updates the in-memory fuzzy search index.

---

## 3. Productivity & Ambient Widgets

Three ambient widgets integrated directly into the workspace top bar and canvas:

### Ambient Clock & Date Pill
- Displays live 12-hour time, AM/PM, day of the week, and date in a single compact pill.
- Smooth real-time updates synchronized to the second.

### Live Weather Badge
- Powered by the Open-Meteo API (zero API key configuration required).
- Fetches real-time temperature (°C), current conditions (sunny, partly cloudy, rain, etc.), and city name. Click the badge to set your city.
- Automatically cached to prevent unnecessary network requests.

### Draggable Floating Scratchpad & Daily Tasks
- **Quick Notes Tab**:
  - Auto-saving markdown/plain text area with live character and word counters.
  - Quick **Copy All** and **Clear** actions.
- **Daily Tasks Tab**:
  - Interactive to-do list with item checkboxes, strike-through styling, and deletion.
- **Floating Controls**:
  - Fully draggable header to position the widget anywhere on screen.
  - State persisted across sessions.

---

## 4. Universal Spotlight Command Palette (`Ctrl+K` or `/`)

A centralized search and command runner for high-velocity navigation.

- **Fast Bookmark Search**: Fuzzy title, URL, breadcrumb, tag, and note search across all boards.
- **Board Quick-Jump**: Type `#<board-name>` to jump directly to any board on the canvas with an animated pulse highlight.
- **Action Commands**: Prefix with `>` to run workspace commands:
  - Theme, layout, scratchpad, privacy blur, tidy up
  - New board, stash tabs, import, trash, backup
  - Find duplicate links, find dead links, sort a board
  - Add a live card, open the side panel, ask Board Tab, suggest tags, show the guide
- **Global Single-Key Shortcuts**:
  - `B`: Add Board
  - `S`: Stash Open Tabs
  - `N`: Open or Close the Scratchpad
  - `P`: Toggle Privacy Blur
  - `T`: Tidy Up the Canvas
  - `?`: Show the Guide
  - `Ctrl+Z`: Undo
  - `Esc`: Close any active modal or menu

---

## 5. Tab Management & Bulk Actions

- **Stash All Tabs Modal**:
  - Open it with the *Stash Tabs* button in the top bar, or press `S`.
  - Review all open tabs with checkboxes to select/deselect specific tabs before stashing.
  - Automatically packages selected tabs into a new dated board (e.g., `Session — Nov 5, 12:00 PM`) or merges into an existing board.
  - Optional declutter checkbox to close saved tabs immediately.
- **One-Click "Open All"**:
  - Header button on each board column to open all links in that board's active page simultaneously.
  - `Shift + Click` opens all links in a clean, dedicated browser window.
- **Drag-and-Drop Ingestion**:
  - Drag links or URLs directly from other browser windows or external applications straight onto a board column to add them instantly.

---

## 6. Canvas Mechanics & Visual Polish

- **✨ Tidy Up Canvas**:
  - Automatically re-organizes scattered boards on the infinite canvas into clean, aligned rows and columns.
- **Board Color Accents**:
  - Assign custom color accents per board or folder from the right-click menu swatches.
  - Dynamically shades board headers, active tab pills, and column borders.
- **Infinite Canvas Pan**:
  - Hold `Space + Left Click Drag` or use `Middle-Click Drag` to smoothly pan across the workspace.
- **Monogram Favicon Generator**:
  - Automatically generates colorful SVG letter monograms for bookmarks without high-resolution favicons.

---

## 7. Light & Dark Mode Overhaul

- **Light Mode Contrast**:
  - Completely retuned Light Mode design tokens (`--bg-body`, `--bg-column`, `--text-primary`, `--surface-hover`, `--column-shadow`).
  - Radio buttons, toggle switches, swatches, and modals now feature high-contrast outlines and visible hover states.
- **Wallpaper Clarity**:
  - Eliminated the white gradient haze on Light Mode (`body[data-theme="light"]::before`), allowing background wallpapers to display at full clarity.
- **Theme Switcher Synchronization**:
  - Settings sidebar controls and Spotlight commands stay in sync regardless of how the theme is toggled.
