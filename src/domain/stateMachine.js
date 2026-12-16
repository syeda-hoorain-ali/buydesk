/**
 * Request state machine (spec section 8.3). A table lists every legal move;
 * anything not in the table is rejected. Guards that need data (policy passed,
 * approver identity) are checked by the caller before it asks for a transition.
 */

export const STATES = [
  'DRAFT', 'PENDING_APPROVAL', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED',
  'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED',
];

/** Terminal states: nothing can leave them. */
export const TERMINAL = ['REJECTED', 'CLOSED', 'CANCELLED'];

/** event -> { from: [allowed states], to: resulting state (or function) } */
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
};

export const EVENTS = Object.keys(TRANSITIONS);

/**
 * @param {string} from current status
 * @param {string} event one of EVENTS
 * @returns {boolean}
 */
export function canTransition(from, event) {
  // hasOwn stops inputs like 'constructor' from matching Object.prototype.
  const t = Object.hasOwn(TRANSITIONS, event) ? TRANSITIONS[event] : undefined;
  return Boolean(t) && t.from.includes(from);
}

/**
 * Apply an event. Throws an Error with code "INVALID_TRANSITION" if not legal.
 * @returns {string} the new status
 */
export function transition(from, event) {
  if (!canTransition(from, event)) {
    const err = new Error(`Cannot ${event} a request in state ${from}`);
    err.code = 'INVALID_TRANSITION';
    throw err;
  }
  return TRANSITIONS[event].to;
}

/** Events that are valid from a state; the UI uses this to show buttons. */
export function allowedEvents(from) {
  return EVENTS.filter((e) => canTransition(from, e));
}
