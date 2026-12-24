/** Writing a handoff, summary or standup note (D-080). Two steps: write it, then see exactly what goes to whom and send it. */

import { useState } from 'react';

import type { Team } from '../api/auth.ts';
import { CAUTION } from '../components/ui.tsx';
import { Problem } from './ui.tsx';

/** Things that look like credentials. Checked before anything is sent; it cannot find every secret. */
const SECRET = /\b(gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S{6,}/i;
export const looksSecret = (text: string) => SECRET.test(text);

const KINDS = [
  ['handoff', 'Handoff', 'What is done, what is left, where to look, and what to watch out for.'],
  ['summary', 'Task summary', 'What was done, and what others should know.'],
  ['standup', 'Standup note', 'Yesterday, today, and what blocks you.'],
] as const;

export function ShareForm({ team, people, sessions, onShare, onCancel }: { team: Team; people: readonly { readonly member_id: string; readonly name: string }[]; sessions: readonly { readonly ref: string; readonly name: string; readonly repository: string | null }[]; /** Sends it; answers with a problem code, or nothing. */ onShare: (body: Record<string, string>) => Promise<string | undefined>; onCancel: () => void }) {
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>('handoff');
  const [recipient, setRecipient] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [project, setProject] = useState('');
  const [session, setSession] = useState('');
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const secret = looksSecret(`${title}\n${text}\n${project}`);
  const to = kind === 'handoff' ? people.find((p) => p.member_id === recipient)?.name : undefined;
  const audience = to === undefined ? `everyone in ${team.name}, also people who join later` : `${to} only`;

  if (checking) {
    return (
      <section aria-label="Check before sharing" className="panel max-w-3xl space-y-4 p-5">
        <h2 className="text-title font-semibold text-ink">Share this with {to ?? team.name}?</h2>
        <div className="rounded-control border border-line bg-canvas p-4">
          <p className="font-semibold text-ink">{title.trim()}</p>
          <p className="mt-2 break-words whitespace-pre-wrap text-body">{text.trim()}</p>
          {(project.trim() !== '' || session !== '') && <p className="mt-3 text-meta text-muted">{[project.trim(), session === '' ? '' : `refers to your session “${sessions.find((s) => s.ref === session)?.name ?? ''}”`].filter(Boolean).join(' · ')}</p>}
        </div>
        <p className="text-base text-muted">It will be stored on the A2A server and can be read by {audience}. You can delete it, but not make someone forget it.</p>
        <Problem code={problem} />
        <div className="flex gap-2">
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const failed = await onShare({ kind, title: title.trim(), body: text.trim(), agreed: 'yes', ...(to === undefined ? {} : { recipient }), ...(project.trim() === '' ? {} : { repository: project.trim() }), ...(session === '' ? {} : { session_ref: session }) });
              setBusy(false);
              setProblem(failed);
            }}
          >
            {busy ? 'Sharing…' : 'Share it'}
          </button>
          <button type="button" className="btn" onClick={() => setChecking(false)}>Change it</button>
        </div>
      </section>
    );
  }
  return (
    <form
      aria-label="Write a handoff or note"
      className="panel max-w-3xl space-y-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!secret) setChecking(true);
      }}
    >
      <div className="flex flex-wrap gap-3">
        <label className="text-base text-muted">What<select className="select mt-1.5 flex" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>{KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
        {kind === 'handoff' && (
          <label className="text-base text-muted">For<select className="select mt-1.5 flex" value={recipient} onChange={(e) => setRecipient(e.target.value)}><option value="">Anyone in {team.name}</option>{people.map((p) => <option key={p.member_id} value={p.member_id}>{p.name} only</option>)}</select></label>
        )}
      </div>
      <label className="block text-base text-muted">Title<input className="field mt-1.5" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="block text-base text-muted">
        Text
        <textarea className="field mt-1.5 py-2" rows={7} required maxLength={4000} placeholder={KINDS.find(([k]) => k === kind)?.[2]} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-base text-muted">Project (optional)<input className="field mt-1.5" maxLength={40} value={project} onChange={(e) => setProject(e.target.value)} /></label>
        <label className="block text-base text-muted">
          Your session (optional)
          <select className="select mt-1.5 w-full" value={session} onChange={(e) => { setSession(e.target.value); const found = sessions.find((s) => s.ref === e.target.value)?.repository; if (project === '' && found != null) setProject(found); }}>
            <option value="">None</option>
            {sessions.map((s) => <option key={s.ref} value={s.ref}>{s.name}</option>)}
          </select>
        </label>
      </div>
      <p className="text-meta text-faint">In your personal history, “Pick up again” prepares a text you can copy, change and paste here.</p>
      {secret && <p role="alert" className={CAUTION}>This looks like it contains a password or key. Remove it before sharing.</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={secret}>Check and share</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
