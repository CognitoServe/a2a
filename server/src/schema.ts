/**
 * The normalized event schema and its runtime validation, shared with the reporter (Stage 2.1).
 *
 * The server does not define events itself: it compiles in the reporter's `event.ts` and `validate.ts`
 * (which depend on nothing else) so both sides accept exactly the same events. Any schema change happens
 * there, once.
 */

export { ACTIVITIES, EVENT_FIELDS, EVENT_TYPES, PROVIDERS, SCHEMA_VERSION, type Activity, type NormalizedEvent } from '../../reporter/src/event.js';
export { validateEvent, type ValidationError, type ValidationErrorCode } from '../../reporter/src/validate.js';
