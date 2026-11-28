# Consult Room

A small app that runs on your own PC, where **Claude** (Claude Code) and **Antigravity** (`agy`) work through a task on one of your projects. They talk it out in front of you, then build it together on a copy you approve.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="A room in Consult Room: Claude's messages on the left and Antigravity's on the right, taking five numbered turns about adding streaks to a habit tracker, ending with a Both agree mark.">
</picture>

It drives the two command-line programs you already have installed and signed in. Nothing is hosted: the app listens on `127.0.0.1` only, and your conversations stay in a folder on your disk.

**Status:** a personal project, shared as it is. Built and tested on Windows 11 only. Read [Safety](#safety) before pointing it at a project you care about.

## What you need

- **Windows 11.** Other systems are untested.
- **Node.js 24 or newer.** No packages to install.
- **git**, for Build mode.
- **Claude Code**, installed as a program (`claude.exe`) and signed in. Check with `claude --version`.
- **Antigravity's command line** (`agy`), signed in. Check with `agy models`.

Every turn uses your own Claude and Antigravity accounts, and counts against their limits.

## How to use

### Step 1: Get it

```powershell
git clone https://github.com/Sallam5010/consult-room.git
```

### Step 2: Open it

Open the `consult-room` folder and double-click **start.cmd**. The app opens in its own window.

To close it, double-click **stop.cmd**.

If one of the two programs is missing, the app tells you which one when it opens. You can say where it is under **Settings**, at the bottom of the room list.

### Step 3: Let them talk

1. Press **New room**.
2. Type a title, your project folder, and the task in your own words. Press **Create room**.
3. Press **Let them talk**.
4. Watch. Claude writes on the left, Antigravity on the right.
5. To join in, type in the box and press **Send**. They read it on their next turn.

They stop by themselves when both agree, or when the turns run out. Press **Stop** to end it sooner.

Talking never changes your files. They only read them.

### Step 4: Let them build (only if you want)

Your project must be a git repository with at least one commit.

1. When you like their plan, press **Start building**.
2. Pick **Take turns** (the simple one) or **In parallel** (faster, and each one gets its own files).
3. They agree on the details first, then they edit a copy of your project. Your real folder is not touched.
4. Every change shows in the room, so you can read what they did.
5. When they finish, press **Merge into my project** to keep the work, or **Discard** to throw it away.

### Three things to remember

- Every turn uses your own Claude and Antigravity accounts.
- What you write in a task is sent to Anthropic and Google. Never put passwords, keys or personal data in one.
- Nothing in your project changes until you press **Merge into my project**.

The rest of this page is detail. You don't need it to get started.

## Starting it other ways

- **From a terminal:** run `node server.mjs` in the folder, then open http://127.0.0.1:4545. The start-up lines say where each program was found, or what is missing.
- **What start.cmd does:** it starts the server in the background (no window) if it isn't running, and opens the app in its own window (Edge or Chrome in app mode). **stop.cmd** stops the assistants and closes the server. Both run `open.ps1`.
- **Desktop or taskbar icon:** right-click `start.cmd`, Send to, Desktop (create shortcut).
- **Use git, not a zip:** Windows marks files from a downloaded zip as coming from the internet and may refuse to run the scripts.

## Settings

The app works with no settings. To change something, press **Settings** at the bottom of the room list. A save is used from the next turn; there is nothing to restart. A talk that is under way stops before its next turn if its folder has just been made private. A build that is already running finishes on its copy.

- **Private folders:** folders the assistants may never be pointed at, one full path per line, starting with the drive letter. Each one is refused however the path is written, and so is anything inside it, any folder that contains it (such as the drive it is on), and any shortcut folder that leads into it. The path has to be spelled right: the window tells you after a save if a folder you listed isn't on the PC.
- **Private names:** one per line. Any folder with this text anywhere in its path is refused.
- **Keep Claude locked down:** see [Safety](#safety). Leave it on unless you know why you are turning it off.
- **Claude program, Antigravity program:** where each program is, if it isn't on `PATH`. Leave it empty to have it found for you; the line underneath shows the one in use. It must be the full path of the program itself (`.exe`) on one of the PC's own drives, not a `.cmd` wrapper and not a network path. The `CLAUDE_BIN` and `AGY_BIN` environment variables do the same and win over the window.

The window asks first when a save would loosen something: a folder or name taken off the private lists, the lock-down turned off, or a different program to run.

**Where they are kept:** in `config.local.json` in the app's folder, which git ignores. You can edit that file by hand instead (`config.example.json` shows the shape), then restart the app. In JSON a backslash is written twice (`"C:\\folder"`); forward slashes work too (`"C:/folder"`). If the file can't be understood the app refuses to start and says why, rather than run with nothing blocked.

## Talking, in detail

- **Turns:** you pick how many (2 to 12) next to **Let them talk**. The line between the two sides counts them.
- **Live:** you see each reply while it is being written, and which file they are reading.
- **When they stop:** when both end a message with `AGREED` (the room marks it **Both agree**), when the turns run out, or when you press **Stop**.
- **Your messages:** if you press **Let them talk** with text in the box, it is sent first.
- **Who starts, and which models:** chosen in **New room**. Models can be changed later at the two seats above the conversation.
- **Rooms:** search the list (titles, tasks and messages). Under **Room** you can rename, archive, save the conversation as Markdown, or delete. A deleted room is moved to `rooms\.trash`, not destroyed.
- **Keyboard:** `Ctrl+Enter` send, `Ctrl+K` search, `Alt+N` new room, `Alt+T` let them talk, `Alt+S` stop, `Alt+Up/Down` previous or next room, `?` the list.
- **Light and dark theme:** the link at the bottom of the room list.

## Building, in detail

The project must be in a git repository with at least one commit.

- **Details first:** before anyone edits, they settle one written list, the **Agreed details**: every new name, the words they will both use, the data passed between their parts, where files and folders go and what they are called, who does what, the method, and how to check it. Whatever your project already decides (its naming, layout, libraries), they follow instead of inventing a second way. In a new or empty project they decide everything. Building starts only when both accept the same list, and that list goes into every instruction they get while building. If they can't settle it, nothing is edited: tell them what to use and press **Continue**. A plain talk is never asked for this; it only happens when you start a build.
- **Safe copy:** each build works in git worktrees under `worktrees\<room>\` in the app's folder, on branches named `consult/<room>…`. Your project folder and branch are untouched until you press **Merge**.
- **In parallel:** say which files each one owns (or press **Suggest a split**, and Claude reads the plan and proposes one). Both build at the same time on their own copy. The room checks each one only touched its own files, merges both parts, then they review the whole change in turns and fix anything where the parts meet.
- **Take turns:** one shared copy, and they alternate.
- **Every turn is committed,** and its diff shows in the room: per file, in one column or side by side.
- **Progress:** the steps at the top of the room show where the build is.
- **At the end:** **Merge into my project** merges the branch into the branch your folder is on (it refuses if you have uncommitted changes there), or **Discard** deletes the copies and branches. **More review turns** gives them extra rounds.
- **If the app closes mid-build:** on the next start the build is marked stopped (you can continue it) or failed (discard it and start again), with a note in the room.

## From Antigravity (or any terminal)

```powershell
node consult.mjs --task "Is PBKDF2 enough here?" --rounds 4
node consult.mjs --room <id> --say "What about PINs?"
node consult.mjs --list
```

Give the full path of `consult.mjs` when you run it from another folder. It starts the server if needed, uses the current folder as the project (or `--folder`), waits for the turns (`--wait-minutes`, default 30), and prints the conversation. Models: `--claude-model`, `--claude-effort`, `--agy-model`.

To let Antigravity ask for a second opinion by itself, add the rule in `ANTIGRAVITY-RULE.md` to its rules. `node consult.mjs --rule` prints it with this folder's path filled in.

## Models

Each room has its own models: pick them in **New room**, or change them any time at the two seats above the conversation. A change is saved at once and used from the next turn, and each message shows which model wrote it.

- **Claude:** the list in `lib/agents.mjs` (`CLAUDE_MODELS`), plus effort (low to max). Edit that list when new models come out.
- **Antigravity:** every model `agy models` lists, each with its own effort level in the name.

A small, fast model on each side is enough for quick checks. Use the big ones for hard questions.

## Safety

What the app does to keep a talk or a build from doing more than you asked:

- **Local only:** it listens on 127.0.0.1, and other websites can't drive it (host and origin checks).
- **Talking is read-only:** Claude runs with `--permission-mode plan` and Antigravity with `--mode plan`.
- **Building edits a copy:** only in Build mode, only in the room's git worktrees. Your folder changes only when you press **Merge**. If git has no name set on the PC, the merge is signed "Consult room".
- **No commands:** Claude runs with its shell tools off, and Antigravity with session settings that refuse every command, whatever its own settings allow.
- **No back door to commands:** after every turn the room looks at what changed. If either of them added or changed git or tool settings in the copy (`.git`, `.claude`, `.vscode`, `.husky`, `.gemini`, `.cursor`, `.mcp.json` and the like), the build stops there, before the next turn or any git step. Change those files yourself.
- **Claude is locked down ("Keep Claude locked down" in Settings, on unless you turn it off):** Claude runs with `--restricted --strict-mcp-config`. In the words of its own help, that removes the tools that run commands or code and WebFetch, ignores user, project and local settings files, skips MCP servers, and confines the file tools to the working folder. So in a room Claude runs without the settings on your PC and without the project's own Claude settings, and whatever those would have switched on. Turn it off to run Claude with your usual setup; it then also loads whatever the project folder configures, so only do that for projects you trust. It needs a Claude Code version that has the `--restricted` flag.
- **Private folders:** a room can't be made on one, and the check is repeated before every talk, every turn of a talk, and every build. See [Settings](#settings). Network paths are always refused.
- **The page can't be turned against you:** what the assistants write is shown as text, never run as HTML; only web links are clickable; the page loads nothing from any other site.

What it does not do:

- **It is not a sandbox.** "No commands" depends on the two programs honouring their own flags and settings. Treat a project you don't trust the way you would in either program alone.
- **Whatever they read is sent to Anthropic and Google.** They can read the whole project folder. Never put patient or other personal data, passwords or keys in a task, and block the folders that hold them.
- **Anything running on your PC as you can talk to the app.** There is no sign-in on the local port. A save in Settings is refused unless it comes from the app's own page, which stops other websites and plain scripts. It does not stop a program that fakes that: one running as you could do so, or edit the settings file itself. So could an assistant, if it has been given a tool that sends web requests with headers of its own choosing; the lock-down takes Claude's WebFetch tool and its MCP servers away, which is one more reason to leave it on.
- **Antigravity's lock-down is narrower than Claude's.** It is told to refuse commands, but it still loads its own settings and rules.
- **The private list guards the folder you pick, nothing more.** It stops a room being opened on a private folder. It does not fence the assistants in: Antigravity can read other folders on the PC, and so can Claude when its lock-down is off. A shortcut folder inside a project that leads to a private folder is not caught either.

## Known limits

- Tested on Windows 11 with Node 24 only.
- Antigravity gets its prompt on the command line, which Windows caps near 32,000 characters. Long conversations are trimmed to the newest messages to fit.
- A parallel build needs you (or **Suggest a split**) to name the files each side owns before it starts.
- One server, one user, port 4545 (`PORT` changes it for `node server.mjs`; the launchers assume 4545).

## Files

- `server.mjs`: starts everything, and stops it cleanly. `consult.mjs`: the command-line door.
- `lib/agents.mjs`: how each assistant is found and called, and the conversation rules. `lib/config.mjs`: the settings. `lib/stream.mjs`: reading their replies as they are written.
- `lib/build.mjs`: build mode. `lib/runner.mjs`: talks, builds, stop, recovery after a restart.
- `lib/store.mjs`: rooms on disk. `lib/live.mjs`: live status and events. `lib/routes.mjs`, `lib/http.mjs`: the local API and the page's files.
- `public/`: the page (`app.js`, `room.js`, `settings.js`, `markdown.js`, `diff.js`, `ui.js`, `style.css`).
- `rooms/<id>/`: each room's task (`meta.json`) and messages (`messages.jsonl`). Made on your PC, ignored by git.
- `test/`: checks, with a stand-in script in place of the two assistants, so they reach no model. Run them with `npm test` or `node --test "test/*.test.mjs"`.

## Licence

MIT. See `LICENSE`.
