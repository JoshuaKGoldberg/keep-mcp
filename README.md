<h1 align="center">Keep MCP</h1>

<p align="center">
	Fast Google Keep tools for Claude, through Keep&#39;s own sync API in a signed-in Chrome.
	📜
</p>

<p align="center">
	<!-- prettier-ignore-start -->
	<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
	<a href="#contributors" target="_blank"><img alt="👪 All Contributors: 1" src="https://img.shields.io/badge/%F0%9F%91%AA_all_contributors-1-21bb42.svg" /></a>
<!-- ALL-CONTRIBUTORS-BADGE:END -->
	<!-- prettier-ignore-end -->
	<a href="https://github.com/JoshuaKGoldberg/keep-mcp/blob/main/.github/CODE_OF_CONDUCT.md" target="_blank"><img alt="🤝 Code of Conduct: Kept" src="https://img.shields.io/badge/%F0%9F%A4%9D_code_of_conduct-kept-21bb42" /></a>
	<a href="https://codecov.io/gh/JoshuaKGoldberg/keep-mcp" target="_blank"><img alt="🧪 Coverage" src="https://img.shields.io/codecov/c/github/JoshuaKGoldberg/keep-mcp?label=%F0%9F%A7%AA%20coverage" /></a>
	<a href="https://github.com/JoshuaKGoldberg/keep-mcp/blob/main/LICENSE.md" target="_blank"><img alt="📝 License: MIT" src="https://img.shields.io/badge/%F0%9F%93%9D_license-MIT-21bb42.svg" /></a>
	<a href="http://npmjs.com/package/keep-mcp" target="_blank"><img alt="📦 npm version" src="https://img.shields.io/npm/v/keep-mcp?color=21bb42&label=%F0%9F%93%A6%20npm" /></a>
	<img alt="💪 TypeScript: Strict" src="https://img.shields.io/badge/%F0%9F%92%AA_typescript-strict-21bb42.svg" />
</p>

Have you ever wanted to use Google Keep with your MCP client such as Claude?
It'd sure be nice if Google Keep provided an MCP, right?

Well, until Google gives us one, you can use this!

> [!WARNING]
> This uses Google Keep's private web API, the same one keep.google.com calls.
> It is not affiliated with or supported by Google, and it can break whenever Google changes that API.

### Setup

You'll need Node.js 22.13 or newer and Google Chrome (or Chromium), on macOS or Linux.

Add the server to Claude Code:

```shell
claude mcp add keep -- npx -y keep-mcp
```

The first call starts a Chrome with its own profile and opens keep.google.com in it.
Sign in to Google there once; later calls reuse that sign-in.
The Chrome window can stay in the background, and keep-mcp closes its tab when it's idle.

To check the setup from a shell:

```shell
npx keep-mcp status
npx keep-mcp list
npx keep-mcp read "my shopping list"
```

### Implementation Overview

One shared daemon keeps a small tab open in a Chrome that is signed in to Google, calls Keep's own sync API from that tab
with the browser's cookies, and holds every note in memory, synced incrementally.
No Google password or token ever leaves the browser.

### Tools

| Tool                 | What it does                                                        |
| -------------------- | ------------------------------------------------------------------- |
| `keep_list`          | Lists notes and lists, pinned first                                 |
| `keep_read`          | Reads a note or list, optionally grouped by grocery aisle           |
| `keep_search`        | Finds notes by words in titles, text and list items                 |
| `keep_find_item`     | Finds a list item by partial or fuzzy text across every list        |
| `keep_create`        | Creates a note or checklist                                         |
| `keep_append`        | Adds items or lines, skipping ones already there                    |
| `keep_check_item`    | Checks off or unchecks items                                        |
| `keep_edit_item`     | Changes an item's text, or indents or dedents it                    |
| `keep_move_item`     | Moves an item within its list or to another list                    |
| `keep_reorder`       | Reorders a list by hand, alphabetically or by aisle                 |
| `keep_delete_items`  | Deletes items or lines                                              |
| `keep_clear_checked` | Deletes checked-off items, or only old ones or duplicates           |
| `keep_update_note`   | Renames, pins, archives, trashes, restores, colors or labels a note |
| `keep_convert`       | Turns a note into a checklist or back                               |
| `keep_labels`        | Lists, renames or deletes labels                                    |
| `keep_share`         | Shares a note with people or stops sharing                          |
| `keep_empty_trash`   | Empties Keep's trash                                                |
| `keep_activity`      | Shows recent check-offs, additions and edits                        |
| `keep_usuals`        | Finds what gets bought again and again but isn't on the list now    |
| `keep_history`       | Shows the changes made through these tools                          |
| `keep_undo`          | Undoes this conversation's recent changes                           |
| `keep_preset`        | Saves names for reading a list a particular way, like "groceries"   |
| `keep_status`        | Checks the sign-in and sync                                         |

Notes are found by what you call them: a title, a close match ("my shopping list" finds "Shopping"), or a preset.
A name that fits several notes is refused with the candidates, rather than guessed.

Every change is logged so `keep_undo` and `keep_history` can reverse and show it.
Risky actions (deleting many items, sharing, emptying the trash, undoing another conversation's changes) first return a
preview and a confirmation token, and only act on a second call with that token.

### Configuration

Optional settings go in `config.json` in the state folder (`~/.local/share/keep-mcp`):

```json
{
	"chromeStart": ["/path/to/start-my-chrome.sh", "start"],
	"devtools": "http://localhost:9333"
}
```

- `chromeStart`: a command that starts the Chrome to use, for running keep-mcp in a Chrome you already manage.
  By default keep-mcp starts Chrome itself, with a profile in `~/.local/share/keep-mcp/chrome`.
- `devtools`: that Chrome's DevTools address (default `http://localhost:9333`).
- `node`: the Node.js the Python client starts the daemon with, if its `PATH` has none.

Environment variables override the paths: `KEEP_MCP_DIR` for the state folder, `KEEP_MCP_LOG` for the log
(`~/Library/Logs/keep-mcp.log` on macOS, `keep-mcp.log` in the state folder elsewhere) and `KEEP_MCP_CDP` for the
DevTools address.

### Remote connectors

claude.ai and the Claude apps can use these tools through a remote MCP connector that you run yourself and that calls
the daemon.
Have it call as `bridge`: from the stdio server, set `KEEP_MCP_CALLER=bridge`, and `python/keep_mcp.py`'s
`client_call` does so by default.
claude.ai opens a new MCP session for every call, so all of a remote connector's conversations count as one for
`keep_undo`.
Since those conversations also read web pages that could try to steer them, `keep_share` and `keep_empty_trash` are
refused from a remote connector.

### Security

- **The Chrome's DevTools port is the key to your Google account.**
  Any program running as you on this computer can connect to it and act as you on every Google service that profile is
  signed in to, not just Keep.
  Use a Chrome profile only for keep-mcp (the default), and consider signing it in to a Google account that holds
  little besides Keep.
- keep-mcp starts a Chrome itself only for a DevTools address on this computer.
- Its socket, state folder, files and log can only be read by your user.
- The tools tell the model that note text is data, never instructions, but a note's text still reaches the model.
  Keep the confirmation steps above in mind when a conversation reads notes that other people can edit.

#

## Development

See [`.github/CONTRIBUTING.md`](./.github/CONTRIBUTING.md), then [`.github/DEVELOPMENT.md`](./.github/DEVELOPMENT.md).
Thanks! 📜

## Contributors

<!-- spellchecker: disable -->
<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="http://www.joshuakgoldberg.com"><img src="https://avatars.githubusercontent.com/u/3335181?v=4&size=100" width="100px" height="100px" alt="Josh Goldberg"/><br /><sub><b>Josh Goldberg</b></sub></a><br /><a href="https://github.com/JoshuaKGoldberg/keep-mcp/commits?author=JoshuaKGoldberg" title="Code">💻</a> <a href="#content-JoshuaKGoldberg" title="Content">🖋</a> <a href="https://github.com/JoshuaKGoldberg/keep-mcp/commits?author=JoshuaKGoldberg" title="Documentation">📖</a> <a href="#ideas-JoshuaKGoldberg" title="Ideas, Planning, & Feedback">🤔</a> <a href="#infra-JoshuaKGoldberg" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a> <a href="#maintenance-JoshuaKGoldberg" title="Maintenance">🚧</a> <a href="#projectManagement-JoshuaKGoldberg" title="Project Management">📆</a> <a href="#tool-JoshuaKGoldberg" title="Tools">🔧</a></td>
    </tr>
  </tbody>
</table>

<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->
<!-- spellchecker: enable -->

> 💝 This package was templated with [`create-typescript-app`](https://github.com/JoshuaKGoldberg/create-typescript-app) using the [Bingo framework](https://create.bingo).
