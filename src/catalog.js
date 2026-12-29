/**
 * What each known file and folder in ~/.claude is for.
 * Source: https://code.claude.com/docs/en/claude-directory (read December 2026).
 *
 * by:    who writes it - 'you', 'claude' (Claude Code itself) or 'both'
 * keep:  what happens if you delete it
 * holds: 'private' when it can contain conversations or file contents, 'secret' for credentials
 * view:  true when the app may show the file's text
 */
const SWEPT = 'Claude Code deletes old entries by itself (after 30 days unless you change cleanupPeriodDays).';

const RULES = [
  // --- things you write
  [/^CLAUDE\.md$/, { title: 'Your global instructions', what: 'Claude reads this at the start of every session, in every project. Good for preferences that always apply. Shorter is better, because it is sent every time.', by: 'you', keep: 'You would lose your global instructions.', view: true, group: 'Instructions' }],
  [/^CLAUDE\.local\.md$/, { title: 'Your private project instructions', what: 'Personal instructions for one project, loaded next to its CLAUDE.md.', by: 'you', keep: 'You would lose these instructions.', view: true, group: 'Instructions' }],
  [/^AGENTS\.md$/, { title: 'Instructions for AI coding agents', what: 'Shared instructions that Claude Code can load in place of a CLAUDE.md.', by: 'you', keep: 'You would lose these instructions.', view: true, group: 'Instructions' }],
  [/^rules$/, { title: 'Rules', what: 'Instructions split into topic files. A rule with a "paths" setting loads only when Claude works on matching files. The others load at the start of every session.', by: 'you', keep: 'You would lose your rules.', group: 'Instructions' }],
  [/^rules\/.+\.md$/, { title: 'A rule', what: 'One topic of instructions for Claude.', by: 'you', keep: 'Claude stops following this rule.', view: true, group: 'Instructions' }],
  [/^settings\.json$/, { title: 'Your settings', what: 'Permissions, hooks, default model, environment variables and plugins that are on. Claude Code enforces these.', by: 'both', keep: 'Do not delete: it holds your preferences.', view: true, group: 'Settings' }],
  [/^settings\.local\.json$/, { title: 'Personal settings for one project', what: 'Same format as settings.json. Claude Code also saves "don\'t ask again" answers here.', by: 'both', keep: 'You would be asked for those permissions again.', view: true, group: 'Settings' }],
  [/^keybindings\.json$/, { title: 'Keyboard shortcuts', what: 'Your own shortcuts for the terminal app.', by: 'you', keep: 'Shortcuts go back to the defaults.', view: true, group: 'Settings' }],
  [/^themes$/, { title: 'Colour themes', what: 'Your own colour themes, picked with /theme.', by: 'you', keep: 'You would lose your themes.', group: 'Settings' }],
  [/^themes\/.+\.json$/, { title: 'A colour theme', what: 'One colour theme.', by: 'you', keep: 'You would lose this theme.', view: true, group: 'Settings' }],
  [/^output-styles$/, { title: 'Output styles', what: 'Sets of instructions that change how Claude works and answers.', by: 'you', keep: 'You would lose your styles.', group: 'Instructions' }],
  [/^output-styles\/.+\.md$/, { title: 'An output style', what: 'Active only while it is selected in settings.', by: 'you', keep: 'You would lose this style.', view: true, group: 'Instructions' }],
  [/^hooks$/, { title: 'Hook scripts', what: 'A common place for the scripts that settings.json runs at set moments. Claude Code does not require this folder.', by: 'you', keep: 'Hooks that point here would stop working.', group: 'Tools' }],
  [/^hooks\/.+/, { title: 'A hook script', what: 'Runs only if settings.json points to it.', by: 'you', keep: 'A hook that points here would stop working.', view: true, group: 'Tools' }],
  [/^skills$/, { title: 'Skills', what: 'Reusable know-how. Each folder has a SKILL.md. Claude sees every description and loads the full text only when a skill is used.', by: 'you', keep: 'You would lose your skills.', group: 'Tools' }],
  [/^skills\/\.trash(\/|$)/, { title: 'Removed synced skills', what: 'Skills that the claude.ai sync removed. You can recover them from here.', by: 'claude', keep: 'You lose the chance to recover them.', group: 'Tools' }],
  [/^skills\/synced$/, { title: 'Skills from claude.ai', what: 'Downloaded from your claude.ai account. Edits here are overwritten by the next sync.', by: 'claude', keep: 'They are downloaded again.', group: 'Tools' }],
  [/^skills\/.*SKILL\.md$/, { title: 'The skill itself', what: 'The description at the top tells Claude when to use it. The rest loads when it is used.', by: 'you', keep: 'The skill disappears.', view: true, group: 'Tools' }],
  [/^skills\/[^/]+$/, { title: 'A skill', what: 'One skill, with its SKILL.md and any files it needs.', by: 'you', keep: 'The skill disappears.', group: 'Tools' }],
  [/^skills\/.+/, { title: 'Part of a skill', what: 'A reference, template or script that the skill can use.', by: 'you', keep: 'The skill may stop working properly.', view: true, group: 'Tools' }],
  [/^commands$/, { title: 'Commands', what: 'Saved prompts you run by typing /name. Skills are the newer way to do this.', by: 'you', keep: 'You would lose your commands.', group: 'Tools' }],
  [/^commands\/.+\.md$/, { title: 'A command', what: 'A saved prompt. The file name is the command name.', by: 'you', keep: 'The command disappears.', view: true, group: 'Tools' }],
  [/^agents$/, { title: 'Subagents', what: 'Helpers with their own instructions and tools. Each runs in its own context and reports back.', by: 'you', keep: 'You would lose your subagents.', group: 'Tools' }],
  [/^agents\/.+\.md$/, { title: 'A subagent', what: 'Its description tells Claude when to hand work to it.', by: 'you', keep: 'The subagent disappears.', view: true, group: 'Tools' }],
  [/^workflows$/, { title: 'Workflows', what: 'Saved scripts that run many subagents together. Each one runs as a command.', by: 'both', keep: 'You would lose your workflows.', group: 'Tools' }],
  [/^workflows\/.+\.js$/, { title: 'A workflow', what: 'One saved workflow script.', by: 'both', keep: 'The workflow disappears.', view: true, group: 'Tools' }],
  [/^agent-memory(\/|$)/, { title: 'Subagent memory', what: 'Notes that subagents keep between runs.', by: 'claude', keep: 'Keep this: subagents would forget what they learned.', holds: 'private', group: 'Memory' }],
  [/^plugins$/, { title: 'Plugins', what: 'Installed plugins, the marketplaces they came from, and the records of both.', by: 'claude', keep: 'Do not delete: it holds your installed plugins. Use /plugin instead.', group: 'Tools' }],
  [/^plugins\/cache(\/|$)/, { title: 'Installed plugin files', what: 'One folder for each installed version of a plugin. Old versions are removed about two weeks after an update.', by: 'claude', keep: 'Use /plugin to remove a plugin.', group: 'Tools' }],
  [/^plugins\/marketplaces(\/|$)/, { title: 'Marketplace copies', what: 'Local copies of the catalogues that plugins are installed from.', by: 'claude', keep: 'Use /plugin to remove a marketplace.', group: 'Tools' }],
  [/^plugins\/synced(\/|$)/, { title: 'Plugins from claude.ai', what: 'Plugins downloaded from your claude.ai account.', by: 'claude', keep: 'They are downloaded again.', group: 'Tools' }],
  [/^plugins\/data(\/|$)/, { title: 'Plugin data', what: 'Files that plugins keep between updates.', by: 'claude', keep: 'Plugins could lose their saved state.', holds: 'private', group: 'Tools' }],
  [/^plugins\/installed_plugins\.json$/, { title: 'Install record', what: 'Which plugins are installed, where and in which version.', by: 'claude', keep: 'Do not delete.', group: 'Tools' }],
  [/^plugins\/known_marketplaces.*\.json$/, { title: 'Marketplace record', what: 'Which marketplaces you added.', by: 'claude', keep: 'Do not delete.', group: 'Tools' }],
  [/^plugins\/.+/, { title: 'Part of the plugin system', what: 'Managed by the /plugin command.', by: 'claude', keep: 'Leave it to /plugin.', group: 'Tools' }],

  // --- things Claude Code writes as you work
  [/^projects$/, { title: 'Conversations and memory', what: 'One folder for each project you worked in. Holds the full record of every session, plus the notes Claude keeps about the project. This is where the usage numbers in this app come from.', by: 'claude', keep: `You could no longer resume past sessions, and Claude's project notes would be gone. ${SWEPT} Notes are kept.`, holds: 'private', group: 'Sessions' }],
  [/^projects\/[^/]+$/, { title: 'One project', what: 'Named after the folder you worked in, with slashes turned into dashes.', by: 'claude', keep: 'You could no longer resume sessions from this project.', holds: 'private', group: 'Sessions' }],
  [/^projects\/[^/]+\/memory(\/|$)/, { title: 'Claude\'s notes on this project', what: 'Auto memory. MEMORY.md is read at the start of each session here, and the other notes when they are needed.', by: 'claude', keep: 'Claude forgets what it learned about this project. These are never cleaned up automatically.', holds: 'private', group: 'Memory' }],
  [/^projects\/[^/]+\/[^/]+\.jsonl/, { title: 'One conversation', what: 'Every message, tool call and tool result of a session, as plain text. Anything Claude read or printed is in here, including secrets.', by: 'claude', keep: `You could no longer resume this session. ${SWEPT}`, holds: 'private', group: 'Sessions' }],
  [/^projects\/[^/]+\/[^/]+\/subagents(\/|$)/, { title: 'Subagent conversations', what: 'The same kind of record, for each subagent the session started.', by: 'claude', keep: 'Removed together with the session.', holds: 'private', group: 'Sessions' }],
  [/^projects\/[^/]+\/[^/]+\/tool-results(\/|$)/, { title: 'Large tool results', what: 'Output that was too long to keep inside the conversation file.', by: 'claude', keep: 'Removed together with the session.', holds: 'private', group: 'Sessions' }],
  [/^projects\/.+/, { title: 'Extra session data', what: 'Files that belong to one session.', by: 'claude', keep: SWEPT, holds: 'private', group: 'Sessions' }],
  [/^history\.jsonl$/, { title: 'Prompt history', what: 'Every prompt you typed, with time and project. Used for the up arrow and Ctrl+R search.', by: 'claude', keep: 'You lose prompt recall. It is kept until you delete it.', holds: 'private', group: 'Sessions' }],
  [/^file-history(\/|$)/, { title: 'File snapshots', what: 'Copies of files from before Claude changed them, so that you can rewind.', by: 'claude', keep: `You could not rewind past sessions. ${SWEPT}`, holds: 'private', group: 'Sessions' }],
  [/^plans(\/|$)/, { title: 'Plans', what: 'Plans that Claude wrote in plan mode.', by: 'claude', keep: `Nothing you would notice. ${SWEPT}`, holds: 'private', group: 'Sessions' }],
  [/^tasks(\/|$)/, { title: 'Task lists', what: 'The to-do lists Claude keeps while it works.', by: 'claude', keep: `You lose task lists, including ones in use. ${SWEPT}`, holds: 'private', group: 'Sessions' }],
  [/^paste-cache(\/|$)/, { title: 'Large pastes', what: 'Long text that you pasted into a prompt.', by: 'claude', keep: `Recalled prompts lose their pasted text. ${SWEPT}`, holds: 'private', group: 'Sessions' }],
  [/^image-cache(\/|$)/, { title: 'Attached images', what: 'Images you attached, saved by older versions.', by: 'claude', keep: 'Nothing you would notice.', holds: 'private', group: 'Leftovers' }],
  [/^uploads(\/|$)/, { title: 'Uploaded files', what: 'Files you attached from the web or phone app to a remote-controlled session.', by: 'claude', keep: `Past sessions lose these attachments. ${SWEPT}`, holds: 'private', group: 'Sessions' }],
  [/^sessions(\/|$)/, { title: 'Running sessions', what: 'Small files that mark which sessions are open right now.', by: 'claude', keep: 'Leave it alone while Claude Code is running.', group: 'Housekeeping' }],
  [/^session-env(\/|$)/, { title: 'Session environment', what: 'Environment variables that hooks saved for a session.', by: 'claude', keep: SWEPT, holds: 'private', group: 'Housekeeping' }],
  [/^shell-snapshots(\/|$)/, { title: 'Shell snapshots', what: 'Your shell aliases and functions, saved so that commands run the way you expect.', by: 'claude', keep: 'Nothing you would notice.', holds: 'private', group: 'Housekeeping' }],
  [/^debug(\/|$)/, { title: 'Debug logs', what: 'Written only while debug logging is on.', by: 'claude', keep: `Nothing you would notice. ${SWEPT}`, holds: 'private', group: 'Housekeeping' }],
  [/^child-logs(\/|$)/, { title: 'Remote control logs', what: 'Logs from claude remote-control.', by: 'claude', keep: SWEPT, holds: 'private', group: 'Housekeeping' }],
  [/^backups(\/|$)/, { title: 'Settings backups', what: 'Earlier copies of ~/.claude.json. Only the newest few are kept.', by: 'claude', keep: 'You could not restore an earlier ~/.claude.json.', holds: 'secret', group: 'Housekeeping' }],
  [/^usage-data(\/|$)/, { title: 'Insights reports', what: 'Reports written by the /insights command.', by: 'claude', keep: `You lose past reports. ${SWEPT}`, holds: 'private', group: 'Statistics' }],
  [/^stats-cache\.json$/, { title: 'Usage totals', what: 'Token and cost totals that /usage shows.', by: 'claude', keep: 'You lose the historical totals.', group: 'Statistics' }],
  [/^cache(\/|$)/, { title: 'Cache', what: 'Things Claude Code can download again, such as its changelog.', by: 'claude', keep: 'Nothing. It is downloaded again.', group: 'Housekeeping' }],
  [/^(feedback|feedback-bundles)(\/|$)/, { title: 'Feedback drafts', what: 'Feedback and bug reports that were not sent yet.', by: 'claude', keep: 'You lose unsent feedback.', holds: 'private', group: 'Housekeeping' }],
  [/^(jobs|daemon)(\/|$)/, { title: 'Background sessions', what: 'The state of sessions that run in the background.', by: 'claude', keep: 'Keep this.', holds: 'private', group: 'Sessions' }],
  [/^dev-mods(\/|$)/, { title: 'Mods Claude wrote', what: 'Changes to the interface that Claude wrote during a session.', by: 'claude', keep: SWEPT, group: 'Housekeeping' }],
  [/^seed-admin(\/|$)/, { title: 'Upload scratch space', what: 'Temporary copies made while a repository is packaged for a cloud session.', by: 'claude', keep: 'Claude Code cleans this up.', holds: 'private', group: 'Housekeeping' }],
  [/^(remote-settings|policy-limits)[^/]*$/, { title: 'Organization settings', what: 'A saved copy of the settings or limits your organization sets.', by: 'claude', keep: 'Nothing. It is fetched again.', group: 'Settings' }],
  [/^\.credentials\.json$/, { title: 'Your login', what: 'The credentials that sign you in. This app never opens it.', by: 'claude', keep: 'Keep this. You would have to sign in again.', holds: 'secret', group: 'Settings' }],
  [/^(todos|statsig|logs)(\/|$)/, { title: 'Left over from older versions', what: 'Current versions of Claude Code no longer write here.', by: 'claude', keep: 'Nothing. Safe to delete.', holds: 'private', group: 'Leftovers' }],
  // Not in the documentation. Described from what they hold on a real machine.
  [/^telemetry(\/|$)/, { title: 'Usage events not sent yet', what: 'Events about how Claude Code runs that could not be sent to Anthropic, kept to try again.', by: 'claude', keep: 'Nothing you would notice.', holds: 'private', group: 'Housekeeping' }],
  [/^\.last-(cleanup|update-result\.json)$/, { title: 'Housekeeping marker', what: 'When Claude Code last cleaned up, or how its last update went.', by: 'claude', keep: 'Nothing. It is written again.', group: 'Housekeeping' }],
  [/^mcp-needs-auth-cache\.json$/, { title: 'MCP servers that need a sign-in', what: 'Remembers which servers asked you to sign in, so that Claude Code does not try them each time.', by: 'claude', keep: 'Nothing. It is written again.', group: 'Housekeeping' }],
  [/^settings\.json\.[^/]+$/, { title: 'A copy of your settings', what: 'Claude Code does not read this copy. You or another tool made it. It can hold the same keys as settings.json.', by: 'unknown', keep: 'You could not go back to these settings.', holds: 'secret', group: 'Settings' }],
  [/^ide(\/|$)/, { title: 'Editor connection', what: 'Connection files for the editor extensions.', by: 'claude', keep: 'Leave it alone while your editor is open.', holds: 'secret', group: 'Housekeeping' }],
  [/(^|\/)\.DS_Store$/, { title: 'macOS folder settings', what: 'Written by Finder. Not part of Claude Code.', by: 'other', keep: 'Nothing. Safe to delete.', group: 'Other' }],
  [/^\.git(\/|$)/, { title: 'Git history', what: 'You keep this folder under version control.', by: 'you', keep: 'You would lose the history.', holds: 'private', group: 'Other' }],
];

const UNKNOWN = {
  title: 'Not in the catalogue',
  what: 'Not described in the Claude Code documentation this app was written from. It may come from a newer version, another tool or you.',
  by: 'unknown', keep: 'Unknown. Check before you delete it.', group: 'Other',
};

/** Describe a path relative to the .claude folder. Always returns something. */
export function describe(rel) {
  for (const [re, info] of RULES) if (re.test(rel)) return { holds: null, view: false, ...info, known: true };
  return { holds: null, view: false, ...UNKNOWN, known: false };
}
