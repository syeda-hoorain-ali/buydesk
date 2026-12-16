/**
 * Role- and state-aware button logic for the issue panel (spec 9.1 table).
 *
 * This is a PURE function so it can be unit tested. The UI only shows what
 * this returns; the server re-checks every click, so this is convenience and
 * clarity, never the security boundary.
 */

/**
 * Work out who the viewer is relative to one request. Prefers the explicit
 * `viewer` block from the server (it knows groups and cost-center finance
 * accounts); falls back to what the client can derive on its own.
 *
 * @param {object} status normalised getRequestStatus data
 * @param {{accountId?:string,isAdmin?:boolean}|null} me result of whoAmI
 * @returns {{isRequester:boolean,isOpenStepApprover:boolean,isProcurement:boolean,isFinance:boolean,isAdmin:boolean}}
 */
export function deriveViewer(status, me) {
  const v = (status && status.viewer) || {};
  const accountId = (me && me.accountId) || v.accountId;
  const requesterId = status && status.request && status.request.requester && status.request.requester.accountId;
  const approvals = (status && status.approvals) || [];
  const open = approvals.find((a) => a.status === 'open');
  const openApproverId = open && open.approver && open.approver.accountId;
  return {
    isRequester: v.isRequester !== undefined ? Boolean(v.isRequester) : Boolean(accountId && accountId === requesterId),
    isOpenStepApprover:
      v.isOpenStepApprover !== undefined
        ? Boolean(v.isOpenStepApprover)
        : Boolean(accountId && accountId === openApproverId),
    isProcurement: Boolean(v.isProcurement),
    isFinance: Boolean(v.isFinance),
    isAdmin: v.isAdmin !== undefined ? Boolean(v.isAdmin) : Boolean(me && me.isAdmin),
  };
}

/**
 * Which action buttons should render?
 *
 * Action ids: edit, add_quote, compare, submit, cancel, approve, reject,
 * request_changes, resubmit, create_po, record_receipt, accept_variance.
 *
 * @param {string} state request state
 * @param {{isRequester?:boolean,isOpenStepApprover?:boolean,isProcurement?:boolean,isFinance?:boolean,isAdmin?:boolean}} viewer
 * @returns {string[]} ordered list of action ids
 */
export function availableActions(state, viewer) {
  const v = viewer || {};
  const actions = [];
  const staff = Boolean(v.isProcurement || v.isFinance);
  const financeOrAdmin = Boolean(v.isFinance || v.isAdmin);

  switch (state) {
    case 'DRAFT':
      if (v.isRequester) actions.push('edit', 'add_quote', 'submit', 'cancel');
      break;
    case 'PENDING_APPROVAL':
      // Editing after submit is a material edit that resets approvals.
      if (v.isRequester) actions.push('edit');
      if (v.isOpenStepApprover) actions.push('approve', 'reject', 'request_changes');
      break;
    case 'CHANGES_REQUESTED':
      if (v.isRequester) actions.push('edit', 'resubmit');
      break;
    case 'APPROVED':
      if (staff) actions.push('create_po');
      if (financeOrAdmin) actions.push('cancel');
      break;
    case 'ORDERED':
      if (staff) actions.push('record_receipt');
      if (financeOrAdmin) actions.push('cancel');
      break;
    case 'PARTIALLY_RECEIVED':
      if (staff) actions.push('record_receipt');
      break;
    case 'RECEIVED':
      // Spec 11.1: accepting a variance is Finance or Jira admin only.
      if (financeOrAdmin) actions.push('accept_variance');
      break;
    default:
      break; // REJECTED, CLOSED, CANCELLED: nothing to do.
  }

  // Comparing quotes is read-only, so anyone who can see two or more quotes may.
  // The panel passes `compare` separately; see canCompare().
  return actions;
}

/**
 * Compare is a read-only helper shown whenever there are at least two quotes.
 * @param {number} quoteCount
 */
export function canCompare(quoteCount) {
  return Number(quoteCount) >= 2;
}

/**
 * Button metadata used to render each action id.
 * `modal` says which dialog opens; `appearance` is the Button appearance.
 */
export const ACTION_META = {
  edit: { label: 'Edit', appearance: 'default', modal: 'edit' },
  add_quote: { label: 'Add quote', appearance: 'default', modal: 'add_quote' },
  submit: { label: 'Submit', appearance: 'primary', modal: 'confirm' },
  cancel: { label: 'Cancel request', appearance: 'subtle', modal: 'confirm' },
  approve: { label: 'Approve', appearance: 'primary', modal: 'confirm' },
  reject: { label: 'Reject', appearance: 'danger', modal: 'confirm' },
  request_changes: { label: 'Request changes', appearance: 'warning', modal: 'confirm' },
  resubmit: { label: 'Resubmit', appearance: 'primary', modal: 'confirm' },
  create_po: { label: 'Create PO', appearance: 'primary', modal: 'confirm' },
  record_receipt: { label: 'Record receipt', appearance: 'primary', modal: 'receipt' },
  accept_variance: { label: 'Accept variance', appearance: 'warning', modal: 'confirm' },
};
