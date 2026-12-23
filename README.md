<p align="center">
  <img src="docs/screenshots/icon.png" width="120" alt="Scratch" />
</p>

<h1 align="center">Scratch</h1>

<p align="center">
  A minimal markdown scratchpad that lives in the corner of your screen — Notion-style editing, GitHub PR linking with <code>@</code>, and automatic sync to your own GitHub repo.
</p>

<p align="center">
  <a href="https://github.com/aryanranderiya/scratch/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/aryanranderiya/scratch?style=flat-square&color=2f6fed" /></a>
  <img alt="macOS 11+" src="https://img.shields.io/badge/macOS-11%2B-black?style=flat-square&logo=apple&logoColor=white" />
  <img alt="Tauri v2" src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square&logo=tauri&logoColor=white" />
</p>

<p align="center">
  <img src="docs/screenshots/notes.png" width="700" alt="Scratch notes" />
</p>

## Why

Obsidian and Notion are heavy. macOS Stickies have no markdown and no sync. Scratch sits between them: a small, flat, Apple-clean window where thoughts, todos, and PR notes live as **plain markdown files** — stored locally, readable by anything, and synced to your own private GitHub repo every few minutes. Nothing is ever lost, and nothing is locked in.

## Features

- **Notion-like editor** — block markdown editing with `/` commands, headings, callouts, task lists, and a Notion-style PR reference card
- **`@` PR linking** — type `@` to search your open pull requests (your repos + org repos), sorted by readiness: passing CI, failing, idle, drafts at the bottom. Already-linked PRs show a blue icon + `Linked` chip
- **PR status checklist** — one click inserts the QA checklist (Tested Autonomously / Files Reviewed / Manually Tested)
- **PR triage board** — a kanban board (separate view) with custom columns, drag & drop, resizable columns, repo filtering, and GitHub-style PR/CI icons
- **Notes sidebar** — docks beside the note in a wide window; drag notes to pin and reorder them, drag its edge to resize, `⌘\` to toggle, `⌘N` for a new note
- **Automatic sync** — notes are plain `.md` files in a local git vault, committed and pushed to your private GitHub repo every few minutes; edits from several machines merge, and a note changed in two places keeps both versions; pull-to-refresh in the PR picker
- **Apple-clean design** — SF Pro throughout, light & dark mode, flat surfaces, macOS segmented tabs, compact bottom-right window
- **iCloud optional** — the vault can live in iCloud Drive alongside GitHub sync

<p align="center">
  <img src="docs/screenshots/kanban.png" width="700" alt="Scratch kanban board" />
</p>

## Download

**[Latest release →](https://github.com/aryanranderiya/scratch/releases/latest)**

| Platform | Artifact |
| --- | --- |
| macOS 11+ (Apple Silicon) | `Scratch_<version>_aarch64.dmg` |

Open the DMG and drag **Scratch** into **Applications**. Scratch is macOS-only: its icons are the system's own SF
Symbols. Intel Macs can build from source — see [Build it yourself](#build-it-yourself).

### Build it yourself

```bash
pnpm install
OPENSSL_STATIC=1 pnpm tauri build   # → src-tauri/target/release/bundle/ (.app + .dmg on macOS)
```

`OPENSSL_STATIC=1` matters: without it the app links Homebrew's `libssl` and only launches on machines that have the
same Homebrew OpenSSL installed.

## Getting started

1. Install prerequisites: [Node 22](https://nodejs.org), [pnpm 10](https://pnpm.io), [Rust stable](https://rustup.rs)
2. `pnpm install`
3. `pnpm tauri dev`

On first launch, connect a GitHub Personal Access Token with `repo` scope. Scratch creates a private `scratch-notes` repository (or syncs to an existing one) and initializes your local vault (default `~/Scratch`, or iCloud Drive).

## Your notes are plain markdown

Every note is a `.md` file in your vault — syncable, grep-able, and readable by any editor:

```markdown
---
title: Untitled
created_at: 1786114051
updated_at: 1786114282
pinned: false
---

[@theexperiencecompany/gaia#901](https://github.com/theexperiencecompany/gaia/pull/901)

- [ ] hey there this is what i'm working on

[@theexperiencecompany/gaia#897](https://github.com/theexperiencecompany/gaia/pull/897)

- [ ] i gotta work on this task
```

The vault is a real git repository — even if Scratch never opened again, your notes, history, and remote are all intact.

A vault in iCloud Drive is the exception: iCloud offloads files it finds idle, which stalls git, so Scratch keeps that
vault's history in `~/Library/Application Support/com.scratch.app/history/` and only the notes stay in iCloud.

## Development

```bash
pnpm dev                              # frontend (Vite)
pnpm tauri dev                        # desktop app
pnpm build                            # typecheck + build frontend
pnpm exec biome check src e2e         # lint
pnpm exec playwright test             # UI tests (headless)
cd src-tauri && cargo test            # backend command tests
pnpm tauri build                      # package .app + .dmg (add OPENSSL_STATIC=1 for a portable build)
```

## Architecture

- **Frontend**: React 19 + TypeScript + Vite + Tailwind v4 + TipTap (editor) + Zustand (state)
- **Backend**: Tauri v2 + Rust — `git2` for sync, `reqwest` for the GitHub API, commands in `src-tauri/src/commands.rs`
- **Notes**: one markdown file per note with YAML frontmatter (`title`, `created_at`, `updated_at`, `pinned`, `pin_order`), stored in a local git vault
- **Sync**: the vault is a git repo on branch `main`; on a timer (default every 3 min) Scratch commits, merges the remote, and pushes using your token
- **Icons**: SF Symbols, drawn by macOS at launch (`src-tauri/src/symbols.rs`) from the names in `src/lib/symbols.json`
- **PR search**: GitHub search API (`is:open is:pr author:<login>` per org, in parallel), cached to disk for fast starts with background refresh
- **PR mentions**: a custom TipTap block node that serializes to `[@org/repo#123](https://github.com/org/repo/pull/123)` — plain markdown, fully portable

## Testing

- `src-tauri/tests/commands.rs` — integration tests exercising the real command handlers through Tauri's mock runtime, including git sync wiring (remote creation, `master` → `main` rename) and config migration
- `e2e/` — Playwright tests driving the built UI with a mocked Tauri IPC layer: editor, @ picker, kanban drag & drop, focus behavior, and layout-overflow audits at 320–900px

## Releasing

Bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then build the disk image:

```bash
scripts/release-mac.sh
```

It builds the app, signs it with the Developer ID certificate in your keychain, notarizes and staples it, and leaves
the DMG in `src-tauri/target/release/bundle/dmg/`. Notarizing needs a login stored once:

```bash
xcrun notarytool store-credentials scratch-notary
```

Then tag the commit and publish the DMG:

```bash
git tag v0.2.0 && git push origin v0.2.0
gh release create v0.2.0 src-tauri/target/release/bundle/dmg/Scratch_0.2.0_aarch64.dmg
```

Release artifacts are built per architecture — a universal arm64 + x86_64 app needs an x86_64 OpenSSL installed as
well, which stock Homebrew does not provide.

