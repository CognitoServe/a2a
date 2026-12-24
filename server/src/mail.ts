/**
 * Outgoing account mail (D-068): sign-up, password reset, address confirmation and invitations. Plain text only.
 *
 * - SMTP through nodemailer, always over verified TLS (`smtps://`, or `smtp://` upgraded with STARTTLS). Any provider
 *   works; none is built in.
 * - Links are built from the configured public address, never from a request's Host header, which the sender controls.
 *   Their token is in the fragment, so it reaches no server log or proxy.
 * - Sending happens after the answer, and failures are not reported to the requester: an answer must not reveal whether
 *   an address has an account. Failures are counted on stderr without addresses.
 */

import nodemailer from 'nodemailer';

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export type SendMail = (mail: Mail) => Promise<void>;

export function smtpMailer(url: string, from: string): SendMail {
  const parsed = new URL(url);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname);
  const transport = nodemailer.createTransport({
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: parsed.port === '' ? (parsed.protocol === 'smtps:' ? 465 : 587) : Number(parsed.port),
    secure: parsed.protocol === 'smtps:',
    // Without this a server (or someone in between) could silently keep the connection in clear text.
    requireTLS: parsed.protocol === 'smtp:' && !loopback,
    ...(parsed.username === '' ? {} : { auth: { user: decodeURIComponent(parsed.username), pass: decodeURIComponent(parsed.password) } }),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return async (mail) => {
    await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text });
  };
}

/** Names are chosen by strangers and mailed to strangers: nothing in them may look like a link to a mail program. */
const plain = (name: string) => name.replace(/[.:/\\@]+/g, ' ').replace(/\s+/g, ' ').trim();

const footer = 'If you did not ask for this, ignore this message: nothing changes.';

export const mails = {
  register: (to: string, link: string): Mail => ({
    to,
    subject: 'Finish creating your A2A account',
    text: `Open this link to choose your name and password:\n\n${link}\n\nIt works once and expires in 24 hours. ${footer}\n`,
  }),
  alreadyRegistered: (to: string, origin: string): Mail => ({
    to,
    subject: 'You already have an A2A account',
    text: `Someone, probably you, tried to create an A2A account with this address. It already has one.\n\nSign in, or choose "Forgot password", at ${origin}\n\n${footer}\n`,
  }),
  reset: (to: string, link: string): Mail => ({
    to,
    subject: 'Reset your A2A password',
    text: `Open this link to choose a new password:\n\n${link}\n\nIt works once and expires in 30 minutes. Everyone signed in to your account is signed out when you use it. ${footer}\n`,
  }),
  confirm: (to: string, link: string): Mail => ({
    to,
    subject: 'Confirm your email address for A2A',
    text: `Open this link to use this address for your A2A account:\n\n${link}\n\nIt works once and expires in 24 hours. ${footer}\n`,
  }),
  changed: (to: string, what: string): Mail => ({
    to,
    subject: 'Your A2A account changed',
    text: `${what}\n\nIf this was not you, reset your password now with "Forgot password" on the sign-in page.\n`,
  }),
  invitation: (to: string, inviter: string, team: string, link: string): Mail => ({
    to,
    subject: 'Invitation to an A2A workspace',
    text: `${plain(inviter)} invites you to the workspace "${plain(team)}" on A2A, which shows a team what its coding agents are doing.\n\n${link}\n\nThe link works once, for this address only. If you do not know the sender, ignore this message.\n`,
  }),
};
