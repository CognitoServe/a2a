# Proposal P-022: repository and branch labels

Status: **approved 2026-12-21 (repository and opt-in branch) and implemented:** D-040, EXP-4.23.

## Can it be done safely?
Yes for repository labels, if a person types the label. Branch names are riskier and should be a separate choice.

| Possible source | Verdict |
|---|---|
| Folder name or path | **No.** Contains local paths, user and customer names |
| Git remote address | **No.** Can contain host names, organisations and even access tokens |
| A label the person types for a folder | **Yes.** They see and choose exactly what is shared |
| Current branch, from `.git/HEAD` | **Only if chosen.** Often holds ticket numbers or a short task description (`fix/acme-invoice-bug`) |

## What would change at the privacy boundary
Today the hook reads two fields of the provider's input: event name and session ID. To know which folder a session is in, it
would also have to read a third, `cwd` (the working folder). Both providers send it (EXP-1.3, EXP-4.11). The path would stay
in the hook's memory only: never stored from the input, never passed to the reporter process, never sent.

## Design
1. `a2a.js label <folder> --name "Web shop" [--branch] --yes`, with `--remove` to undo it. Without a label nothing new is
   read or sent.
2. The folder and its label are kept in a file in the reporter's owner-only folder on this device. This is the one
   place where a path is stored, because the person entered it. It is never sent.
3. The hook compares `cwd` with the labelled folders (the closest parent wins) and passes on only the label.
4. With `--branch` it also reads `.git/HEAD` of that folder: at most 256 bytes, no `git` program is started, no other Git
   file is read except the pointer file of a worktree. A detached commit, or a name that breaks the rules below, gives no branch.
5. Any failure means no label. The event is still sent, and the agent is never delayed or stopped (same 2-second limit).

**New event fields (schema version 2; version 1 stays accepted):**

| Field | Type | Rule |
|---|---|---|
| `repository` | text or absent | 1 to 40 characters, the rules of device labels, no `/` or `\` |
| `branch` | text or absent | 1 to 80 characters of `A–Z a–z 0–9 . _ - /`; only allowed together with `repository` |

Server: one migration adds both as empty columns to `events` and `session_index`. The newest value of a session is shown on
its card and details, with a repository filter. Retention deletes them with the events.

**Who sees them:** the same people who see the session. Sharing "nothing" hides them as well.

## What remains a risk
- A person can type something sensitive as a label. The command shows it and says who will see it before saving.
- With `--branch`, future branch names are shared without being shown first.
- Removing a label stops new events from carrying it; labels already sent stay until retention deletes them.

## Decisions (1: yes; 2: opt-in; 3: visible to everyone who sees the session)
1. May the hook read `cwd`, in memory only, for labelled folders?
2. Branch names: opt-in with `--branch` (recommended), or leave them out of V1?
3. Should labels be visible to everyone who sees the session (recommended), or need a further choice?
