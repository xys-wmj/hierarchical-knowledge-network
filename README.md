# Hierarchical Knowledge Network

**English** | [简体中文](README.zh-CN.md)

<p align="center">
  <img src="assets/banner.svg" alt="Hierarchical Knowledge Network" width="100%">
</p>

[![GitHub release](https://img.shields.io/github/v/release/xys-wmj/hierarchical-knowledge-network?label=release)](https://github.com/xys-wmj/hierarchical-knowledge-network/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/xys-wmj/hierarchical-knowledge-network/ci.yml?branch=main&label=CI)](https://github.com/xys-wmj/hierarchical-knowledge-network/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Hierarchical Knowledge Network (HKN) upgrades Obsidian's built-in graph view into a knowledge network that is **directed, split into three layers, and filterable by connected network**, and automatically creates `remember/` and `subconscious/` archive copies for middle- and lower-layer notes.

The plugin takes over the existing **Graph view**: just open Obsidian's original graph view—no new view is needed.

---

## Feature Overview

- **Directed arrows**: if A's body contains `[[B]]`, the arrow in the graph points from A to B; two edges that link to each other curve slightly to avoid overlapping.
- **Drag to create links**: right-click and hold on a node in any layer, drag along the arrow to another note, and release to insert a new link to the target at the **beginning** of the source note; undo and redo are supported with `Ctrl+Z` / `Ctrl+Y`.
- **Automatic three-layer layout**: white upper layer, light gray middle layer, and dark blue-black lower layer; a blue line separates the upper/middle layers, and a purple-red line separates the middle/lower layers. The dividers are slowly undulating curves, and note nodes also carry deterministic offsets to keep arrows from bunching up.
- **Borderless free dragging**: the canvas has no hard-coded world edges; nodes can be moved horizontally and vertically to any position and can cross the regions that other knowledge networks originally occupied; a node changes layers only when it crosses a curved divider and is released. Positions are persisted as absolute X + layer-band-relative Y. Dragging a divider changes the heights of the three layers.
- **Box selection and multi-select**: `Ctrl/Cmd+click` nodes to add them to or remove them from the selection one at a time; on empty space, `Ctrl/Cmd+left-click` and drag (which adds to the existing selection) or right-click and hold then drag (which replaces the selection) to marquee-select multiple nodes; dragging any selected node moves all selected nodes together, and on release they are all written to the layer containing the majority of the nodes.
- **Native-style search**: the search box in the top-left corner of the graph supports names, paths, tags, aliases, and body text, plus quoted phrases, negations, and prefixes such as `file:` / `path:` / `tag:` / `content:` / `#tag`.
- **Bookshelf-style network filtering**: lists every mutually disconnected knowledge network in the vault in descending order of total link count; names can be edited and multiple networks can be shown at once.
- **Directional layout**: within a layer, link sources sit lower and link targets sit higher, with lightweight node separation that preserves a lively, organic feel rather than a mechanical grid. The initial automatic placement roughly separates different knowledge networks, and horizontal region widths are estimated dynamically from network size; this partitioning affects initialization only—it draws no network divider lines and does not restrict later dragging.
- **Real-time layer masking**: show only the middle layer and above, or only the upper layer; after filtering, connectivity is recomputed and newly split networks are named with prefixes such as `A1-` and `B2-`.
- **Link and backlink coordination**: links pointing to lower layers take on normal text color in the body; lower-layer sources do not appear in the backlinks panel of upper/middle-layer notes.
- **Safe archiving**: middle-layer notes are copied to `remember/` and lower-layer notes to `subconscious/`, preserving the original directory structure automatically; by default the plugin only "blocks"—nothing is deleted or synced.
- **Hidden per-note options**: each note automatically receives a line of HTML comment metadata. It is hidden in Live Preview / Reading view and can be edited by switching to Source mode; changes take effect as soon as the note is closed, including moving its storage location.
- **File explorer auto-repair**: "illegal operations" such as dragging a note or an entire folder into or out of an archive directory, dragging a generated copy, or renaming an archive root directory are all normalized, leaving no duplicate or wrongly layered copies behind.

---

## Installation

### Install from Obsidian's Community Plugins (Recommended)

Once the plugin is listed in the official [Community plugins directory](https://community.obsidian.md/plugins), you can search for **Hierarchical Knowledge Network** under **Settings → Community plugins → Browse**, then install and enable it. After that, Obsidian will check for updates automatically from this repository's GitHub Releases.

If you can't find it yet, it is still in the review queue; use BRAT or manual installation below instead. Once it is listed, you can keep updating through BRAT or install the same plugin from the community store—both use the same plugin ID, so you won't end up with two copies.

### Install with BRAT (Supports Auto-Update)

1. Install and enable [BRAT](https://github.com/TfTHacker/obsidian42-brat) (Beta Reviewers Auto-update Tool).
2. Run the command `BRAT: Add a beta plugin for testing`.
3. Enter `xys-wmj/hierarchical-knowledge-network`.
4. Enable **Hierarchical Knowledge Network**. BRAT installs it from GitHub Releases and checks for updates afterward.

### Manual Installation

Download the following three files from the [latest Release](https://github.com/xys-wmj/hierarchical-knowledge-network/releases/latest):

```text
<your vault>/.obsidian/plugins/hierarchical-knowledge-network/
├── main.js
├── manifest.json
└── styles.css
```

Then enable **Hierarchical Knowledge Network** under **Settings → Community plugins** (you must first turn off Restricted mode).

### Build from Source

Requires Node.js 18+:

```bash
npm install
npm run build
```

After the build completes, `main.js` is generated in the repository root. During development, run `npm run dev` to watch for source changes.

`minAppVersion` in `manifest.json` is `1.8.0`; the plugin is currently designed for desktop only (`isDesktopOnly: true`).

---

## Usage

### Graph View

Open the native **Graph view**, and the plugin replaces its nodes and links with a layered canvas. The icons on the right are, in order:

| Icon | Function |
| --- | --- |
| Rotating arrow | Restore the default layer proportions and fit the view |
| Four-corner arrows | Fit all notes (borderless canvas; range calculated dynamically from actual content) |
| Slider | Open the display settings panel |
| Bookshelf | Open the knowledge network bookshelf |

Canvas interactions:

| Operation | Effect |
| --- | --- |
| Left-drag a node | Moves it freely; drag across the blue or purple-red line and release to change layers; there are no network boundaries or canvas-edge limits |
| Left-drag empty space | Pans the canvas (borderless) and keeps the current multi-selection |
| Left-click empty space (without dragging) | Clears all node selections and resets temporary canvas state such as the box-selection preview, hover, and tooltips; search, bookshelf, and layer filters remain unchanged |
| Mouse wheel | Zooms centered on the mouse position |
| Double-click empty space | Fits all notes (range calculated dynamically from actual content) |
| Click a node | Opens the note |
| `Ctrl/Cmd+click` a node | Toggles the node's selection without opening the note |
| `Ctrl/Cmd+left-click` and drag on empty space | Draws a dashed selection box and adds to the existing selection; a click without dragging behaves like a normal empty-space click and clears all selections |
| Right-click and hold on empty space for about 0.45 seconds, then drag | Draws a dashed selection box and replaces the current selection (no Ctrl needed) |
| Drag any selected node | Moves all selected nodes together; on release, all of them are written to the layer containing the majority of the nodes, with the dragged primary node used as the tiebreaker |
| Right-click a node | Opens the node menu (change layer, block, sync, delete, create link) |
| Right-click and hold a node for about 0.6 seconds, then drag | Draws an arrow from the source note toward the mouse; release over a target node to insert a new link at the **beginning** of the source note. Supported for nodes in every layer |
| `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) | Undo / redo links created through the graph; active when the canvas has focus and does not interfere with the search box's or editor's native undo |
| Right-drag the blue or purple-red line | Adjusts the heights of the three layer bands |
| Hover over a node | Shows the title, path, and connection count |

Layer filter buttons, bookshelf filters, and display settings only affect the current canvas; they do not modify note content.

### Graph Search

The search box is in the top-left corner of the canvas, matching the position in the native graph:

- Type text directly: matches file names, paths, tags, aliases, and body text at the same time.
- `"full phrase"`: matches phrases containing spaces.
- `-word`: excludes notes containing the word (can be combined with other conditions).
- `file:word`: matches file names only.
- `path:word`: matches paths only.
- `tag:word` or `#tag`: matches tags.
- `content:word`: matches body text only.

Matching notes are highlighted and keep their labels; other notes are dimmed and their labels are temporarily hidden. Clearing the search restores the full layout and labels.

### Display Settings

Click the slider icon on the right to open display settings:

- **Node size**: `0.7`–`3.0`, default `1.7`.
- **Label font size**: `9`–`28 px`, default `14 px`.
- **Reset all node positions**: removes all manually dragged positions and restores the automatic layout.

The same sliders also appear on the plugin settings page, along with an additional "Restore default layout" button. Dragged positions and sizes are persisted.

### Knowledge Network Bookshelf

The bookshelf treats notes that "can always reach each other through links" as one network (weakly connected components; isolated notes also become separate networks).

- By default, sorted by **total link count in descending order**.
- Click checkboxes to show multiple networks at once; "Select all / Deselect all" is supported.
- Names in each row can be edited directly and are persisted.
- Filter buttons:
  - **All**: shows all three layers, grouped by the original networks.
  - **Hide lower layer**: removes lower-layer notes and recomputes connected components.
  - **Upper layer only**: keeps only upper-layer notes and recomputes connected components.
- After filtering, newly split sets are prefixed with `letter + number`, for example `A1-project-name` and `B2-project-name`; the letter carries over from the original network's designation, and the number is ordered by the subset's link count.

### Layering Rules

- All new notes are placed in the **upper white layer** by default.
- Within a layer, link sources point downward and link targets point upward; strongly connected cycles are centered as a whole.
- Nodes in the same network undergo lightweight pairwise separation to avoid complete overlap; nodes that have been dragged manually keep their positions with priority.
- The initial layout estimates horizontal regions from knowledge network size: larger networks get wider regions, and a single note occupies only a narrow region. These regions are used only for automatic placement; no network divider lines are drawn, and they do not restrict the user's later movement.
- After filtering or a layer change, the graph recomputes networks and positions from the currently visible nodes.
- The default layer-band proportions are `38% / 30% / 32%`; drag the curved dividers to adjust them, and the proportions are saved.
- The automatic layout is deterministic: the same vault data remains roughly stable after rescans and does not explode into a random rearrangement each time.
- Manually dragged nodes can come to rest anywhere on the canvas; Fit view expands the range according to their actual positions.

### Visual Effects and Backlinks

- Links to **lower-layer** notes are still clickable but no longer show the link color or underline, so they look like normal text (applies in both Reading view and Live Preview).
- When a lower-layer note links to a middle/upper-layer note, the target note's **backlinks panel** hides these rows originating from the lower layer.
- With the default "block" option, clicking a link to an archived note in another note opens the copy in `remember/` or `subconscious/` and preserves heading anchors; opening the original note directly still works normally.
- Original notes in the lower layer are hidden from the file explorer on the left; the `subconscious/` folder itself is also always hidden. Search, the graph, and `remember/` can still see these notes normally.

### remember / subconscious Archives

When a note is moved to layer 2 or 3, the plugin automatically creates the following at the vault root:

```text
remember/
subconscious/
```

and copies the note according to "prefix + original relative path", for example:

```text
projects/beta/Beta Hub.md
→ remember/projects/beta/Beta Hub.md
→ subconscious/projects/beta/Beta Hub.md
```

- `remember/` is a normal, visible directory.
- `subconscious/` remains in Obsidian's index and can be found by search and the knowledge graph, but it is hidden from the file explorer by default.
- The original note has three independent options: **Delete the original note**, **Block links to the original note**, and **Scheduled sync**. Only "block" is enabled by default.
- Once the original note is deleted, the archived copy becomes a full-fledged note; if it changes layers afterward, the file itself moves between the vault root and the two archive directories along with its layer.
- Generated copies are managed by the plugin; editing a copy directly does not propagate changes back to the original note, and the copy is restored from the original note on the next check.

### Invalid Drag-and-Drop and Automatic Repair

Moves and renames in the file explorer are also treated as layer intent and normalized according to the destination:

| Operation | Result |
| --- | --- |
| A regular note dragged into `remember/` or `subconscious/` | Becomes an archive-native note of that layer; the old copy and mapping are cleaned up |
| An archive-native note dragged out of an archive directory | Reverts to an upper-layer note, and the layer metadata is updated to `1` as well |
| An entire folder dragged into/out of an archive directory | The above rules are applied to all Markdown notes in the folder |
| A generated copy moved within the same archive | The copy is kept, only the mapping path is updated, and the original note's layer stays the same |
| A generated copy dragged into another archive | The original note is switched to the destination layer, and the copy is rebuilt in the correct directory |
| A generated copy dragged outside the archive directories | The original note returns to the upper layer, and the extra copy is removed |
| A generated copy deleted | It is automatically rebuilt as long as the original note still exists |
| The original note deleted | The copy becomes a full-fledged note, and no duplicate node appears in the graph |
| Renaming / moving the `remember/` or `subconscious/` root directory | Fixed directories cannot be moved; the plugin restores them immediately and shows a notice |
| Deleting an entire archive directory | Remaining regular notes have the required copies rebuilt according to their layers; deleted archive-native notes are not brought back |
| Restoring a file from `.trash` or moving a file into it | Trash moves are not mistaken for layer changes |
| A hand-written invalid `layer` value | Only `1` / `2` / `3` are accepted (`-1` is treated as `3`); any other value is normalized to `1` |

If both the original note and the copy of a mapping no longer exist, the plugin removes the stale mapping on the next scan.

### Per-Note Hidden Metadata

The plugin automatically inserts a line of HTML comment into Markdown notes. It sits after the YAML frontmatter and before the body:

```markdown
<!-- hkn-meta {"layer":1,"delete":false,"block":true,"sync":false} -->
```

| Field | Meaning |
| --- | --- |
| `layer` | `1` upper layer (white), `2` middle layer (light gray, remember), `3` lower layer (dark blue-black, subconscious) |
| `delete` | Delete the original note after copying is complete (follows Obsidian's file deletion preference) |
| `block` | Links in other notes jump to the copy; the original note can still be opened and edited separately |
| `sync` | One-way sync of changes from the original note to the copy at the interval configured in settings |

How to edit:

1. Switch the current note to **Source mode** (command: `Toggle Live Preview/Source mode`).
2. Modify the JSON fields in the comment.
3. Close the note and the changes take effect immediately; if you changed `layer`, the copy directory is adjusted as well.

The metadata line is hidden in Live Preview and Reading view, so it does not interfere with normal reading. The order of the YAML frontmatter, headings, and body text is not disrupted; new links inserted through the graph's "right-click, hold, and drag" gesture are explicitly placed after the metadata line and at the very beginning of the body.

### Settings and Commands

Options in settings:

- **Automatically inject hidden metadata**: enabled by default. When disabled, new or existing notes are not automatically given metadata (the manual command still works).
- **Background sync interval**: default 30 seconds.
- **Graph node size / graph label font size**: linked with the in-canvas display settings.
- **Restore default layout**: clears all manually dragged positions.
- **Sync copies now**, **Rescan**.

When deleting an original note or removing an archive copy, the plugin always uses Obsidian's `FileManager.trashFile()`, so it follows the deletion behavior selected in Obsidian under **Files and links** (move to trash or delete permanently).

The command palette provides:

- Open Hierarchical Knowledge Network
- Rescan knowledge network
- Sync remember / subconscious copies now
- Populate hidden HKN metadata for all notes
- Reset dragged positions of all nodes in the graph

---

## Design Notes

- **Network discovery**: builds an undirected graph from Obsidian's parsed links and finds weakly connected components; sorts them weighted by link occurrence count.
- **Directed layout**: first computes strongly connected components (Tarjan) for each network, then performs longest-path layering on the condensed DAG; afterward, a few rounds of barycenter ordering reduce crossings, followed by lightweight node separation.
- **Directional positioning**: link sources are placed lower within the layer and targets higher; strongly connected components with no reliable direction are centered and given deterministic jitter.
- **Borderless layout**: horizontal regions are estimated dynamically from network size and used only for the initial automatic placement; the canvas draws no network divider lines and stores no fixed world boundaries. The fit range is calculated dynamically from the actual positions of all current nodes.
- **Position persistence**: manual positions are saved as "absolute world X + layer-band-relative Y", so they can span networks, extend beyond the original regions or canvas edges, and remain stable after resizing the window or dragging dividers; the legacy "network-relative X" is automatically converted to absolute positions on the first layout.
- **Box selection and group movement**: box-selection hits are determined by circle-rectangle intersection in screen space; when dragging a multi-selection, the starting positions of all members are recorded and the same displacement is applied. On release, the visual layer band of each member is tallied and the majority layer becomes the target layer; members in minority layers are pulled into the target layer band, and metadata and archive copies are updated in a single pass through the batch layer-change API.
- **Copies**: copy paths are recorded in the plugin data; renaming or moving the original note moves the copy along with it, and startup checks for and repairs missing, wrongly layered, or leftover copies.
- **Hidden metadata**: in Live Preview, a CodeMirror line decoration hides the metadata line; Source mode is unaffected.
- **Normalization**: file system events are the final authority on layers; the plugin's internal copies, moves, and writes are distinguished from user actions by one-shot suppression flags to avoid self-triggering loops.

Main source code:

```text
src/
├── main.ts                 # Plugin lifecycle, commands, settings, snapshots, and archive coordination
├── core/
│   ├── types.ts            # Types, constants, default settings
│   ├── graph.ts            # Weakly connected components, filtering and splitting, naming
│   └── meta.ts             # hkn-meta comment parsing and write-back
├── view/
│   ├── layout.ts           # SCC / layering / horizontal ordering / node separation
│   └── GraphOverlay.ts     # Canvas graph, search, bookshelf, dragging, zooming
├── notes/
│   └── archive.ts          # remember / subconscious copy management
└── patches/
    ├── LinkDecorator.ts    # Link de-coloring, backlink hiding, file explorer hiding, blocked-link jumps
    └── metaLine.ts         # Hide metadata line in Live Preview
```

---

## Known Limitations

- The plugin replaces the rendering of the native Graph view; the native graph's "force parameters / groups / native filter panel" do not apply to the new Canvas. The replacements are: custom search, display settings, bookshelf multi-select, and layer filtering.
- The new canvas always displays the vault's connected networks as a whole and does not follow the native graph's "Local graph" depth setting.
- Hiding in the file explorer relies on Obsidian's DOM structure; with third-party file explorer plugins or special themes, hiding may be incomplete.
- Link de-coloring, backlink hiding, and blocked-link redirection rely on Obsidian's DOM; these document-level enhancements mainly take effect in the main window, and editors in separate pop-out windows may not apply all styles or jump rules.
- Copies whose original note has been deleted appear in the graph as full-fledged notes; while the original note still exists, the generated copy is not shown as an extra duplicate node.
- `sync` is one-way (original note → copy). Editing an automatically generated mirror copy directly does not modify the original note in reverse.
- `subconscious/` is only hidden in the file explorer; search, other plugins, and third-party sync tools can still see these files. If you use cloud sync, exclude this directory as needed.
- Undo/redo history for links created in the graph is kept only in the current plugin session and is cleared after reloading Obsidian or the plugin; if the source note has been modified since the link was created, undo/redo refuses to run and shows a notice to avoid overwriting new content.
- Auto-injection writes a hidden metadata line once to each Markdown note in the vault; back up the vault before enabling it for the first time.
- Deleting the original note is irreversible (unless Obsidian is configured to move deleted files to the trash, or a backup exists); the default behavior only copies and blocks—nothing is deleted.

---

## Privacy and Data Safety

- **Fully local**: the plugin has no server, makes no network requests, and collects no telemetry or usage data.
- **Modifies vault files**: the plugin writes a single hidden `hkn-meta` HTML comment line into managed Markdown notes; creates `remember/` and `subconscious/` copies when a note moves to layer 2/3; and deletes original files only when "delete the original note" is explicitly checked (off by default, and follows Obsidian's file deletion preference).
- **Backup advice**: before enabling the plugin for the first time or adjusting layers in bulk, back up your vault or use version control such as Git.
- **Security reports**: do not report vulnerabilities publicly; report them privately following the process in [SECURITY.md](SECURITY.md).

## Compatibility

- Desktop only (`isDesktopOnly: true`), with a minimum Obsidian version of `1.8.0`.
- Development and testing are based on Obsidian `1.8.x`. The plugin touches some of Obsidian's internal APIs; if problems appear after a major Obsidian upgrade, update to the latest plugin version first and then file an issue.
- Combinations with third-party file explorers, themes, and sync tools have not been tested individually; see [Known Limitations](#known-limitations) for details.

## Automatic Updates

This plugin is distributed through GitHub Releases: each version corresponds to a tag without a `v` prefix and includes `main.js`, `manifest.json`, and `styles.css`. The community plugin store and BRAT both read updates from here. After installation, updates do not change the plugin ID, settings, or graph data.

## Support and Feedback

- Usage questions, feature requests, and bug reports: [GitHub Issues](https://github.com/xys-wmj/hierarchical-knowledge-network/issues)
- Before submitting, search for an existing issue and provide the plugin version, Obsidian version, operating system, and reproduction steps in the template.
- For security vulnerabilities, use the private reporting channel in [SECURITY.md](SECURITY.md).

## Contributing

PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development environment, code structure, and commit requirements, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for the community code of conduct. See [RELEASING.md](RELEASING.md) for the release process.

## Disclaimer

This plugin is an independent open-source project and is not officially affiliated with Obsidian. Obsidian is a trademark of its owner. The plugin name and description are used only to indicate compatibility.

The only official distribution channels are this repository's GitHub Releases and the Obsidian Community Plugins directory. Use binaries obtained from other sources with caution.

## License

[MIT](LICENSE) © 2026 xys

See [CHANGELOG.md](CHANGELOG.md) for the complete changelog.
