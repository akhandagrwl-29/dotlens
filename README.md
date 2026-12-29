# dotlens

See what is in your `.claude` folder: what each file does, how often each skill, command and subagent is used, and an open estimate of how useful it is.

**[Website](https://akhandagrwl-29.github.io/dotlens/)** · **[Live demo](https://akhandagrwl-29.github.io/dotlens/demo/)** with made-up data

```sh
npx claude-dotlens
```

It opens a page on your own machine. Nothing is installed for good, nothing is uploaded, and nothing in the folder is changed.

Just want to look around? This shows made-up sample data instead of your folder:

```sh
npx claude-dotlens --demo
```

You need [Node.js](https://nodejs.org) 18.17 or newer. It is made for macOS. Linux and Windows should work too, but have had less testing.

## What you see

- **Overview**: sessions, messages per day, your most used tools, what takes up space, and things worth a look, such as skills with no recorded use.
- **Tools**: every skill, command, subagent and MCP server, with its uses, when it was last used, and a usefulness estimate you can open to see how it was made. Plugins and hooks are listed too.
- **Sessions**: every conversation still in the folder. Search by what was said, title, branch, folder or ID. Resume one in a new Terminal window (macOS), or copy the command or the session ID.
- **Folder**: every file and folder, with what it is for, who writes it, how big it is and what happens if you delete it.
- **How it works**: the rules behind the numbers, inside the app.

## Options

| Option | What it does |
| --- | --- |
| `--demo` | Use made-up sample data |
| `--dir <folder>` | Look at another `.claude` folder, such as a project's |
| `--port <number>` | Start from this port (default 4777). If it is taken, the next free one is used |
| `--no-open` | Do not open the browser |

If you set `CLAUDE_CONFIG_DIR`, dotlens uses that folder.

## How uses are counted

Claude Code leaves three records. They overlap, and each can miss some, so dotlens shows the highest one and never adds them up.

1. **Conversation files** in `projects/`. They show every run and how it went. Claude Code normally deletes them after 30 days.
2. **A counter** in `~/.claude.json` for skills and commands. It outlives the conversations.
3. **Your prompt history** in `history.jsonl`, for commands you typed.

A resumed session repeats old lines, so everything is counted once by its id. A call that was blocked before it started, by a permission rule, a hook or auto mode, is not counted as a use or as an error.

A plugin that you have from two places, such as a marketplace and claude.ai, has its skills listed once.

## How usefulness is estimated

**Claude Code does not record whether a skill helped you.** The number is a formula over things that are recorded, and the app shows the parts next to it.

```
score = clean runs × activity
```

- **Clean runs**: the share of runs with no error, that you did not stop or decline, and where your next message did not read like a correction ("No, wrong file").
- **Activity**: 50%, plus up to 30% for how often it ran in the last 30 days, plus up to 20% for how recently.

With fewer than 3 recorded runs there is no number.

What it gets wrong: a skill you need twice a year scores low even if it saves you a day. The correction check only knows English and only looks at the opening words. And a run with no sign of trouble is not proof of a good result. Use it to decide what to look at, not what to delete.

## Privacy

A `.claude` folder can hold your conversations, file contents and passwords as plain text. So:

- The server listens on `127.0.0.1` only. Other machines can't reach it.
- The address holds a random key that changes at every start. Without it, other users of your machine and web pages you visit get nothing.
- dotlens never goes online. It has no analytics and no dependencies, and the page loads nothing from outside.
- It only reads. It never writes to the folder.
- The Sessions tab searches what you and Claude wrote and shows short pieces of it, with likely passwords and keys hidden. That text stays in memory while dotlens runs and is never saved. Tool output is not searched, and every other tab shows counts only.
- **Resume in Terminal** starts `claude --resume` in the folder the session started in. From then on Claude Code writes to that conversation, as it always does.
- It never opens your login file, and the Folder tab does not open history, conversations, memory notes, backups or files it doesn't know.
- When it shows a settings or skill file, it hides every `env` and `headers` value and anything that looks like a key or password. **That check can miss some.** Names of projects, skills and files are shown as they are. Look before you share a screenshot.

## Limits

- The format of the conversation files is internal to Claude Code and can change. dotlens was written against version 2.1.358. It skips what it does not understand and says how many lines it skipped.
- Skills that live inside your projects are counted when used, but shown as "Elsewhere", because they are not in this folder.
- Work done in cloud sessions or on another computer is not in this folder.
- Token figures for descriptions and instructions are the text length divided by four.

## Work on it

There is no build step.

```sh
git clone https://github.com/akhandagrwl-29/dotlens
cd dotlens
npm run demo
npm test
```

`src/catalog.js` holds the explanation of each file. If Claude Code adds a folder that shows up as "Not in the catalogue", that is the place to add it.

To make a single-page preview with sample data, run `node scripts/build-preview.js`.

The website is the `docs` folder. It is not part of the npm package. After a change to the app, run `node scripts/build-preview.js --site` to rebuild its live demo.

## Licence

MIT. dotlens is an independent project. It is not made or endorsed by Anthropic. Claude is a trademark of Anthropic.
