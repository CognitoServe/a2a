/**
 * Security audit log (D-037 §9, step 7e): actor, action, target ID and time only. Never a secret, a login name
 * that was typed, an address or a request body. Written in the same transaction as the action it records, so an
 * action that cannot be recorded does not happen. `actor` null: not signed in, or the operator's admin command.
 */

import type { Queryable } from './state.js';

export type AuditAction =
  | 'login'
  | 'login_failed'
  | 'account_locked'
  | 'password_changed'
  | 'account_created'
  | 'account_deleted'
  | 'email_confirmed'
  | 'profile_changed'
  | 'identity_linked'
  | 'identity_unlinked'
  | 'session_revoked'
  | 'team_created'
  | 'team_deleted'
  | 'member_left'
  | 'role_owner'
  | 'role_admin'
  | 'role_member'
  | 'invitation_revoked'
  | 'device_approved'
  | 'device_denied'
  | 'invitation_created'
  | 'invitation_accepted'
  | 'member_removed'
  | 'enrollment_code_created'
  | 'reporter_enrolled'
  | 'reporter_rotated'
  | 'reporter_revoked'
  | 'sharing_nothing'
  | 'sharing_status_only'
  | 'sharing_activity'
  | 'usage_shared'
  | 'usage_private'
  | 'post_shared'
  | 'post_deleted'
  | 'handoff_accepted'
  | 'handoff_declined'
  | 'handoff_done';

export const AUDIT_RETENTION_DAYS = 365;

/** `teamId`: makes the entry part of that workspace's history, which its owners and admins may read (D-080). */
export async function audit(db: Queryable, actor: string | null, action: AuditAction, target: string | null, teamId: string | null = null): Promise<void> {
  await db.query('INSERT INTO audit_log (actor_user_id, action, target_id, team_id) VALUES ($1, $2, $3, $4)', [actor, action, target, teamId]);
}

export async function purgeAuditLog(db: Queryable): Promise<number> {
  return (await db.query('DELETE FROM audit_log WHERE at < now() - make_interval(days => $1)', [AUDIT_RETENTION_DAYS])).rowCount ?? 0;
}
