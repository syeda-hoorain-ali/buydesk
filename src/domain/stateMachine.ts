/**
 * Request state machine (spec section 8.3). A table lists every legal move;
 * anything not in the table is rejected. Guards that need data (policy passed,
 * approver identity) are checked by the caller before it asks for a transition.
 */

export const STATES = [
  'DRAFT', 'PENDING_APPROVAL', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED',
  'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED',
] as const;

/** Every status a purchase request can have. */
export type RequestStatus = (typeof STATES)[number];

/** Terminal states: nothing can leave them. */
export const TERMINAL: readonly RequestStatus[] = ['REJECTED', 'CLOSED', 'CANCELLED'];

/** event -> { from: [allowed states], to: resulting state } */
const TRANSITIONS = {
  SUBMIT: { from: ['DRAFT'], to: 'PENDING_APPROVAL' },
  CANCEL_DRAFT: { from: ['DRAFT'], to: 'CANCELLED' },
  APPROVE_STEP: { from: ['PENDING_APPROVAL'], to: 'PENDING_APPROVAL' }, // next step opens
  APPROVE_LAST: { from: ['PENDING_APPROVAL'], to: 'APPROVED' },
  REJECT: { from: ['PENDING_APPROVAL'], to: 'REJECTED' },
  REQUEST_CHANGES: { from: ['PENDING_APPROVAL'], to: 'CHANGES_REQUESTED' },
  MATERIAL_EDIT: { from: ['PENDING_APPROVAL'], to: 'PENDING_APPROVAL' }, // steps reset to 1
  RESUBMIT: { from: ['CHANGES_REQUESTED'], to: 'PENDING_APPROVAL' },
  CREATE_PO: { from: ['APPROVED'], to: 'ORDERED' },
  RECEIVE_PARTIAL: { from: ['ORDERED', 'PARTIALLY_RECEIVED'], to: 'PARTIALLY_RECEIVED' },
  RECEIVE_ALL: { from: ['ORDERED', 'PARTIALLY_RECEIVED'], to: 'RECEIVED' },
  CLOSE: { from: ['RECEIVED'], to: 'CLOSED' },
  CANCEL_AFTER_APPROVAL: { from: ['APPROVED', 'ORDERED'], to: 'CANCELLED' },
  // Requester withdraws a request that is waiting or was sent back.
  WITHDRAW: { from: ['PENDING_APPROVAL', 'CHANGES_REQUESTED'], to: 'CANCELLED' },
  // System event when the Jira work item is deleted: releases the commitment.
  WORK_ITEM_REMOVED: { from: ['DRAFT', 'PENDING_APPROVAL', 'CHANGES_REQUESTED', 'APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED'], to: 'CANCELLED' },
} as const satisfies Record<string, { from: readonly RequestStatus[]; to: RequestStatus }>;

/** Everything that can happen to a request. */
export type RequestEvent = keyof typeof TRANSITIONS;

export const EVENTS = Object.keys(TRANSITIONS) as RequestEvent[];

/**
 * @param from current status
 * @param event one of EVENTS
 */
export function canTransition(from: string, event: string): event is RequestEvent {
  // hasOwn stops inputs like 'constructor' from matching Object.prototype.
  if (!Object.hasOwn(TRANSITIONS, event)) return false;
  const allowed: readonly string[] = TRANSITIONS[event as RequestEvent].from;
  return allowed.includes(from);
}

/**
 * Apply an event. Throws an Error with code "INVALID_TRANSITION" if not legal.
 * @returns the new status
 */
export function transition(from: string, event: string): RequestStatus {
  if (!canTransition(from, event)) {
    throw Object.assign(new Error(`Cannot ${event} a request in state ${from}`), { code: 'INVALID_TRANSITION' });
  }
  return TRANSITIONS[event].to;
}

/** Events that are valid from a state; the UI uses this to show buttons. */
export function allowedEvents(from: string): RequestEvent[] {
  return EVENTS.filter((e) => canTransition(from, e));
}
