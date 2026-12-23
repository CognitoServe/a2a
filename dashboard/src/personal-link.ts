/**
 * The personal history viewer runs on the person's own computer (Level 2, D-057), never on this server: these are
 * plain links to it. The page itself asks the viewer for nothing; the viewer checks its own token.
 */
export const PERSONAL_VIEWER = 'http://127.0.0.1:8796/';

/** A link that opens one session's conversation in the viewer on this computer. */
export const personalConversationLink = (sessionRef: string): string => `${PERSONAL_VIEWER}#session=${sessionRef}`;
