/**
 * Tool name to activity category (D-045, Level 1). Runs on the reporter: the tool name is read from the hook
 * payload, looked up here and dropped; only the category leaves the machine. The table lists tool names of
 * Claude Code, Codex and Antigravity hooks as their documentation and observed payloads name them. Anything else, including
 * MCP tools (`mcp__…`) and custom tools, is `other`: unknown names are never forwarded or guessed from.
 *
 * Testing is deliberately absent: a shell tool running tests is indistinguishable from any other command
 * without reading the command, which is never read.
 */

import type { Activity } from '../event.js';

const TABLE: Readonly<Record<string, Activity>> = {
  // Reading files.
  Read: 'read',
  NotebookRead: 'read',
  view_image: 'read',
  // Searching the codebase.
  Grep: 'search',
  Glob: 'search',
  LS: 'search',
  // Changing existing files.
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  apply_patch: 'edit',
  // Writing new or whole files.
  Write: 'create',
  // Terminal commands.
  Bash: 'command',
  BashOutput: 'command',
  KillShell: 'command',
  PowerShell: 'command',
  shell: 'command',
  local_shell: 'command',
  exec_command: 'command',
  unified_exec: 'command',
  // The web.
  WebFetch: 'web',
  WebSearch: 'web',
  web_search: 'web',
  // Sub-agents.
  Task: 'delegate',
  Agent: 'delegate',
  // Antigravity (documented names, and the names older releases used).
  read_file: 'read',
  view_file: 'read',
  read_resource: 'read',
  list_dir: 'search',
  grep_search: 'search',
  find_by_name: 'search',
  edit_file: 'edit',
  replace_file_content: 'edit',
  multi_replace_file_content: 'edit',
  write_file: 'create',
  write_to_file: 'create',
  run_command: 'command',
  search_web: 'web',
  read_url_content: 'web',
  invoke_subagent: 'delegate',
};

/** The category of a tool name, `other` when unknown; `undefined` when the payload had no usable name. */
export function activityOf(toolName: unknown): Activity | undefined {
  if (typeof toolName !== 'string' || toolName.length === 0 || toolName.length > 200) return undefined;
  return Object.hasOwn(TABLE, toolName) ? TABLE[toolName] : 'other';
}
