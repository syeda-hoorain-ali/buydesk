/**
 * BuyDesk issue panel (spec 9.1).
 *
 * Shown on Jira work items that carry the `buydesk` label. It loads the
 * request with `invoke('getRequestStatus', {issueKey})` and renders by role
 * and state. The server re-checks every click, so the buttons here are a
 * convenience, never the security boundary.
 *
 * UI Kit rules (AGENTS.md): only components from '@forge/react', never
 * <div>/<span>, and DynamicTable (not Table).
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  DatePicker,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Select,
  Stack,
  Text,
  TextArea,
  useProductContext,
} from '@forge/react';
import type { ReactNode } from 'react';
import { callService, useService } from '../shared/hooks';
import { normalizeStatus, outstandingQty, sortApprovals } from '../shared/normalize';
import { ACTION_META, availableActions, canCompare, deriveViewer } from '../shared/buttons';
import { buildActionCall, cancelNeedsReason, validateQuote, validateReceipt } from '../shared/actions';
import {
  budgetEffectText,
  commentRequired,
  dateOrEmpty,
  describeAction,
  formatDate,
  formatMoney,
  matchTexts,
  parseAmount,
  roleLabel,
  showsQuoteHint,
  stepStatusText,
  submitChecks,
} from '../shared/format';
import {
  ConfirmModal,
  DemoModeBanner,
  ErrorBanner,
  Field,
  Loading,
  Person,
  Section,
  SourceBadge,
  StateLozenge,
  TextInput,
} from '../shared/components';
import type { TextInputProps } from '../shared/components';
import type { QuoteForm } from '../shared/actions';
import type {
  ActionId,
  ActivityEvent,
  ApprovalStep,
  BudgetView,
  MatchView,
  PolicyBoxView,
  Quote,
  RequestLine,
  RequestStatus,
  RequestStatusView,
  ServiceError,
  WhoAmI,
} from '../shared/types';

/** The confirmation shown before a quote's prices are copied into the lines. */
interface SelectQuoteDialog {
  type: 'select_quote';
  quote: Quote;
}

/** Which dialog is open, with the data that dialog needs. */
type Dialog = { type: 'confirm'; action: ActionId } | SelectQuoteDialog | { type: 'edit' | 'add_quote' | 'receipt' | 'compare' };

/** Props of a dialog that works on the whole request. */
interface RequestDialogProps {
  status: RequestStatusView;
  onDone: () => void;
  onCancel: () => void;
}

/** Build a DynamicTable head from a list of column titles. */
const makeHead = (titles: string[]) => ({
  cells: titles.map((t) => ({ key: t, content: t })),
});

/** Build a DynamicTable row; `cells` is an array of strings or elements. */
const makeRow = (key: string, cells: ReactNode[]) => ({
  key,
  cells: cells.map((content, i) => ({ key: `${key}-${i}`, content })),
});

/* ---------------------------------------------------------------------------
 * Small presentational blocks
 * ------------------------------------------------------------------------- */

/** Budget, spent, committed, remaining and the effect of this request. */
const BudgetStrip = ({ budget, currency }: { budget: Partial<BudgetView>; currency: string }) => {
  if (!budget || budget.budget === undefined) {
    return <Text color="color.text.subtle">No budget information is available for this cost center.</Text>;
  }
  const money = (v: number | null | undefined) => formatMoney(v, currency);
  // How this request relates to the figures (null = rejected/cancelled: no effect shown).
  const effect = budgetEffectText(budget);
  return (
    <Stack space="space.100">
      <Inline space="space.300" shouldWrap>
        <Field label="Budget">
          <Text>{money(budget.budget)}</Text>
        </Field>
        <Field label="Spent">
          <Text>{money(budget.spent)}</Text>
        </Field>
        <Field label="Committed">
          <Text>{money(budget.committed)}</Text>
        </Field>
        <Field label="Remaining">
          <Text>{money(budget.remaining)}</Text>
        </Field>
        {effect ? (
          <Field label={effect.label}>
            <Text color={budget.overBudget ? 'color.text.danger' : 'color.text'}>{money(budget.after)}</Text>
          </Field>
        ) : null}
      </Inline>
      {effect ? <Text color="color.text.subtle">{effect.note}</Text> : null}
      {!effect ? (
        <Text color="color.text.subtle">This request does not count against the budget.</Text>
      ) : budget.overBudget ? (
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance="removed" isBold>
            ✖ Over budget
          </Lozenge>
          <Text color="color.text.danger">
            This request is {money(budget.amountOver)} over the remaining budget. Finance override required.
          </Text>
        </Inline>
      ) : (
        <Lozenge appearance="success">✔ Within budget</Lozenge>
      )}
    </Stack>
  );
};

/** Required approval steps, unmet block rules and warnings. */
const PolicyBox = ({ policy }: { policy: PolicyBoxView }) => {
  const nothing = !policy.steps.length && !policy.unmet.length && !policy.warnings.length;
  if (nothing) return <Text color="color.text.subtle">No policy rules apply yet.</Text>;
  return (
    <Stack space="space.100">
      {policy.steps.map((s, i) => (
        <Text key={`step-${i}`}>
          {stepStatusText(s.status)} · {s.label || roleLabel(s.role)}
        </Text>
      ))}
      {policy.unmet.map((u, i) => (
        <Text key={`unmet-${i}`} color="color.text.danger">
          ⛔ Must fix: {u.message}
        </Text>
      ))}
      {policy.warnings.map((w, i) => (
        <Text key={`warn-${i}`} color="color.text.warning">
          ⚠ Warning: {w.message}
        </Text>
      ))}
    </Stack>
  );
};

/** Line items table. */
const LinesTable = ({ lines, currency }: { lines: RequestLine[]; currency: string }) => (
  <DynamicTable
    label="Request lines"
    head={makeHead(['Description', 'Qty', 'Unit price', 'Line total', 'Vendor'])}
    rows={lines.map((l, i) =>
      makeRow(`line-${l.lineNo || i}`, [
        l.description || '-',
        String(l.quantity),
        formatMoney(l.unitPrice, currency),
        formatMoney(l.lineTotal !== undefined ? l.lineTotal : Number(l.quantity) * Number(l.unitPrice), currency),
        l.vendor || '-',
      ])
    )}
    emptyView={<EmptyState header="No lines yet" description="Use Edit to add at least one line." />}
  />
);

interface QuotesTableProps {
  quotes: Quote[];
  currency: string;
  selectedQuoteId?: string | null;
  canSelect: boolean;
  onSelect: (quote: Quote) => void;
  state: RequestStatus;
}

/** Quote table; requester can pick a quote while the request is a draft. */
const QuotesTable = ({ quotes, currency, selectedQuoteId, canSelect, onSelect, state }: QuotesTableProps) => (
  <DynamicTable
    label="Vendor quotes"
    head={makeHead(['Vendor', 'Total', 'Days', 'Valid until', 'Terms', ''])}
    rows={quotes.map((q, i) =>
      makeRow(`quote-${q.id || i}`, [
        q.id && q.id === selectedQuoteId ? `✔ ${q.vendor} (selected)` : q.vendor,
        formatMoney(q.total, currency),
        q.deliveryDays === undefined || q.deliveryDays === null ? '-' : String(q.deliveryDays),
        formatDate(q.validUntil),
        q.terms || '-',
        canSelect && q.id !== selectedQuoteId ? (
          <Button spacing="compact" onClick={() => onSelect(q)}>
            Use this quote
          </Button>
        ) : (
          ''
        ),
      ])
    )}
    emptyView={
      // The "add a quote" hint only makes sense while quotes can still be added.
      <EmptyState header="No quotes yet" description={showsQuoteHint(state) ? 'Add a quote to compare vendors before submitting.' : undefined} />
    }
  />
);

/**
 * Small "demo mode" marker for trail steps and activity events that were only
 * allowed because demo mode relaxed segregation of duties. It carries text,
 * so the meaning never depends on colour alone.
 */
const DemoMark = ({ on }: { on: boolean }) => (on ? <Lozenge appearance="moved">demo mode</Lozenge> : null);

/** Text cell, followed by the demo-mode marker when the row was a demo-mode decision. */
const WithDemoMark = ({ text, demo }: { text: string; demo: boolean }) =>
  demo ? (
    <Inline space="space.050" alignBlock="center" shouldWrap>
      <Text>{text}</Text>
      <DemoMark on />
    </Inline>
  ) : (
    text
  );

/** Approval trail: step, approver name + role, decision, time, comment. */
const ApprovalTrail = ({ approvals }: { approvals: ApprovalStep[] }) => (
  <DynamicTable
    label="Approval trail"
    head={makeHead(['Step', 'Approver', 'Decision', 'When', 'Comment'])}
    rows={sortApprovals(approvals).map((a, i) =>
      makeRow(`appr-${i}`, [
        String(a.step),
        // Name (resolved by the server, or looked up by <User>) followed by the role.
        <Inline space="space.050" alignBlock="center">
          <Person row={a} prefix="approver" fallback="Unassigned" />
          <Text>({a.roleLabel || roleLabel(a.role)})</Text>
        </Inline>,
        <WithDemoMark text={stepStatusText(a.status)} demo={a.demoMode === true} />,
        a.decidedAt ? formatDate(a.decidedAt) : '-',
        a.comment || '-',
      ])
    )}
    emptyView={<EmptyState header="No approval steps yet" description="Steps appear once the request is submitted." />}
  />
);

/**
 * Three-way match block shown after ordering. Quantities (`ordered`,
 * `received`) are plain unit counts; the money values are shown separately.
 */
const MatchBlock = ({ match, currency }: { match: MatchView; currency: string }) => {
  const t = matchTexts(match, currency);
  return (
  <Stack space="space.100">
    <Text>{t.quantities}</Text>
    <Inline space="space.300" shouldWrap>
      <Field label="Ordered value">
        <Text>{t.orderedValue}</Text>
      </Field>
      <Field label="Received value">
        <Text>{t.receivedValue}</Text>
      </Field>
      <Field label="Variance">
        <Text>{t.variance}</Text>
      </Field>
    </Inline>
    {(match.flags || []).length === 0 ? (
      <Lozenge appearance="success">✔ Match passes</Lozenge>
    ) : (
      (match.flags || []).map((f, i) => (
        <Text key={`flag-${i}`} color="color.text.danger">
          ⚠ {f.message || String(f)}
        </Text>
      ))
    )}
  </Stack>
  );
};

/** Last 10 audit events with a source badge each. */
const ActivityList = ({ activity }: { activity: ActivityEvent[] }) => (
  <DynamicTable
    label="Recent activity"
    head={makeHead(['When', 'Source', 'Actor', 'Event'])}
    rows={activity.map((e, i) =>
      makeRow(`act-${i}`, [formatDate(e.at), <SourceBadge source={e.source} />, <Person row={e} prefix="actor" />, <WithDemoMark text={e.summary || e.event || '-'} demo={e.demoMode === true} />])
    )}
    emptyView={<EmptyState header="No activity yet" description="Events appear as people and agents work on this request." />}
  />
);

/* ---------------------------------------------------------------------------
 * Dialogs with their own forms
 * ------------------------------------------------------------------------- */

interface FormModalProps {
  title: string;
  busy: boolean;
  error: ServiceError | null;
  onCancel: () => void;
  onSave: () => void;
  saveLabel: string;
  saveDisabled?: boolean;
  children?: ReactNode;
}

/** Wrap a form dialog (title, body, footer buttons) in the standard Modal chrome. */
const FormModal = ({ title, busy, error, onCancel, onSave, saveLabel, saveDisabled, children }: FormModalProps) => (
  <ModalTransition>
    <Modal onClose={busy ? undefined : onCancel} width="large">
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          {children}
          {error ? <ErrorBanner error={error} /> : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Inline space="space.100">
          <Button appearance="subtle" onClick={onCancel} isDisabled={busy}>
            Go back
          </Button>
          <Button appearance="primary" onClick={onSave} isDisabled={busy || saveDisabled}>
            {busy ? 'Saving…' : saveLabel}
          </Button>
        </Inline>
      </ModalFooter>
    </Modal>
  </ModalTransition>
);

/**
 * A labelled single-line input with an inline validation message. It is the
 * shared UNCONTROLLED TextInput (defaultValue + onChange), so fast typing never
 * loses or doubles keystrokes; see components.tsx for why.
 */
const TextField = (props: TextInputProps) => <TextInput {...props} />;

/** Add-quote form (spec 9.1): vendor, total, delivery days, terms, optional pasted text. */
const AddQuoteDialog = ({ requestNo, onDone, onCancel }: { requestNo: string; onDone: () => void; onCancel: () => void }) => {
  const [f, setF] = useState({ vendor: '', total: '', deliveryDays: '', validUntil: '', terms: '', rawText: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof QuoteForm, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ServiceError | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((prev) => ({ ...prev, [k]: v }));

  const save = async () => {
    const errs = validateQuote(f);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    const res = await callService('addQuote', {
      requestNo,
      vendor: f.vendor.trim(),
      total: parseAmount(f.total),
      deliveryDays: Number(f.deliveryDays),
      validUntil: f.validUntil || undefined,
      terms: f.terms.trim() || undefined,
      rawText: f.rawText.trim() || undefined,
    });
    setBusy(false);
    if (res.ok) onDone();
    else setError(res.error);
  };

  return (
    <FormModal title={`Add quote to ${requestNo}`} busy={busy} error={error} onCancel={onCancel} onSave={save} saveLabel="Add quote">
      <TextField label="Vendor" isRequired defaultValue={f.vendor} onChange={set('vendor')} error={errors.vendor} />
      <TextField label="Total quoted" isRequired defaultValue={f.total} onChange={set('total')} error={errors.total} placeholder="e.g. 6250.00" />
      <TextField label="Delivery days" isRequired defaultValue={f.deliveryDays} onChange={set('deliveryDays')} error={errors.deliveryDays} />
      <Stack space="space.050">
        <Text weight="bold">Valid until (optional)</Text>
        {/* Uncontrolled: no value prop, so an empty picker really is empty. */}
        <DatePicker placeholder="No date" onChange={(v) => set('validUntil')(dateOrEmpty(v))} />
      </Stack>
      <TextField label="Terms (optional)" defaultValue={f.terms} onChange={set('terms')} />
      <Stack space="space.050">
        <Text weight="bold">Pasted quote text (optional)</Text>
        <TextArea defaultValue="" onChange={(e) => set('rawText')(e && e.target ? e.target.value : '')} />
      </Stack>
    </FormModal>
  );
};

/** Edit dialog: header fields and every line's quantity, unit price and vendor. */
const EditDialog = ({ status, onDone, onCancel }: RequestDialogProps) => {
  const { request, lines } = status;
  const [f, setF] = useState({
    title: request.title || '',
    needBy: request.needBy || '',
    justification: request.justification || '',
  });
  const [rows, setRows] = useState(
    lines.map((l) => ({ lineNo: l.lineNo, description: l.description, quantity: String(l.quantity), unitPrice: String(l.unitPrice), vendor: l.vendor || '' }))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ServiceError | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const setRow = (i: number, k: 'quantity' | 'unitPrice' | 'vendor') => (v: string) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));

  const save = async () => {
    // Validate numbers client-side for fast feedback; the server validates again.
    for (const r of rows) {
      if (!Number.isInteger(Number(r.quantity)) || Number(r.quantity) < 1 || !(parseAmount(r.unitPrice) >= 0)) {
        setFormError('Each line needs a whole quantity of at least 1 and a unit price of 0 or more.');
        return;
      }
    }
    setFormError(null);
    setBusy(true);
    const res = await callService('updateRequest', {
      requestNo: request.requestNo,
      expectedVersion: request.version,
      fields: {
        title: f.title.trim(),
        needBy: f.needBy || undefined,
        justification: f.justification.trim(),
        lines: rows.map((r) => ({
          lineNo: r.lineNo,
          quantity: Number(r.quantity),
          unitPrice: parseAmount(r.unitPrice),
          vendor: r.vendor.trim() || undefined,
        })),
      },
    });
    setBusy(false);
    if (res.ok) onDone();
    else setError(res.error);
  };

  return (
    <FormModal title={`Edit ${request.requestNo}`} busy={busy} error={error} onCancel={onCancel} onSave={save} saveLabel="Save changes">
      {request.state === 'PENDING_APPROVAL' ? (
        <SectionMessage appearance="warning" title="⚠ Editing resets approvals">
          <Text>Changing quantity, unit price, vendor or cost center restarts approval at step 1. The reason is recorded.</Text>
        </SectionMessage>
      ) : null}
      {formError ? <Text color="color.text.danger">✖ {formError}</Text> : null}
      <TextField label="Title" defaultValue={f.title} onChange={(v) => setF((p) => ({ ...p, title: v }))} />
      <Stack space="space.050">
        <Text weight="bold">Need-by date</Text>
        <DatePicker defaultValue={request.needBy || undefined} onChange={(v) => setF((p) => ({ ...p, needBy: dateOrEmpty(v) }))} />
      </Stack>
      <Stack space="space.050">
        <Text weight="bold">Justification</Text>
        <TextArea defaultValue={request.justification || ''} onChange={(e) => setF((p) => ({ ...p, justification: e && e.target ? e.target.value : '' }))} />
      </Stack>
      <Heading size="small" as="h3">
        Lines
      </Heading>
      {rows.map((r, i) => (
        <Stack key={`edit-line-${r.lineNo}`} space="space.050">
          <Text weight="bold">{r.description}</Text>
          <Inline space="space.100" shouldWrap>
            <TextField label="Quantity" defaultValue={r.quantity} onChange={setRow(i, 'quantity')} />
            <TextField label="Unit price" defaultValue={r.unitPrice} onChange={setRow(i, 'unitPrice')} />
            <TextField label="Vendor" defaultValue={r.vendor} onChange={setRow(i, 'vendor')} />
          </Inline>
        </Stack>
      ))}
    </FormModal>
  );
};

/** Record-receipt dialog: pick a line that still has outstanding quantity. */
const ReceiptDialog = ({ status, onDone, onCancel }: RequestDialogProps) => {
  const open = status.lines.filter((l) => outstandingQty(l) > 0);
  const [line, setLine] = useState<RequestLine | null | undefined>(open[0] || null);
  const [qty, setQty] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ServiceError | null>(null);

  const save = async () => {
    if (!line) return;
    const problem = validateReceipt({ quantity: qty }, outstandingQty(line));
    setMsg(problem);
    if (problem) return;
    setBusy(true);
    const { method, payload } = buildActionCall('record_receipt', status.request.requestNo, { lineNo: line.lineNo, quantity: Number(qty) });
    const res = await callService(method, payload);
    setBusy(false);
    if (res.ok) onDone();
    else setError(res.error);
  };

  return (
    <FormModal
      title={`Record receipt for ${status.request.requestNo}`}
      busy={busy}
      error={error}
      onCancel={onCancel}
      onSave={save}
      saveLabel="Record receipt"
      saveDisabled={!line}
    >
      {open.length === 0 ? (
        <Text>Every line is already fully received.</Text>
      ) : (
        <>
          <Stack space="space.050">
            <Text weight="bold">Line</Text>
            <Select
              options={open.map((l) => ({ label: `${l.description} (${outstandingQty(l)} outstanding)`, value: l.lineNo }))}
              value={line ? { label: `${line.description} (${outstandingQty(line)} outstanding)`, value: line.lineNo } : null}
              onChange={(opt: { value: number }) => setLine(open.find((l) => l.lineNo === opt.value))}
            />
          </Stack>
          <TextField label="Quantity received" isRequired defaultValue={qty} onChange={setQty} error={msg} />
        </>
      )}
    </FormModal>
  );
};

/** Compare-quotes dialog (P1): ranked table, warnings and the rationale. */
const CompareDialog = ({ requestNo, currency, onCancel }: { requestNo: string; currency: string; onCancel: () => void }) => {
  const { status, data, error, reload } = useService('compareQuotes', { requestNo });
  return (
    <FormModal title={`Compare quotes for ${requestNo}`} busy={false} error={null} onCancel={onCancel} onSave={onCancel} saveLabel="Close">
      {status === 'loading' ? <Loading label="Comparing quotes" /> : null}
      {status === 'error' ? <ErrorBanner error={error} onRetry={reload} /> : null}
      {status === 'ready' ? (
        <Stack space="space.150">
          <DynamicTable
            label="Ranked quotes"
            head={makeHead(['Rank', 'Vendor', 'Total', 'Days', 'Warnings'])}
            rows={((data && data.ranked) || []).map((q, i) =>
              makeRow(`cmp-${i}`, [
                String(q.rank || i + 1),
                q.vendor,
                formatMoney(q.total, currency),
                q.deliveryDays === undefined ? '-' : String(q.deliveryDays),
                (q.warnings || []).map((w) => `⚠ ${w.message || w}`).join(' ') || '✔ None',
              ])
            )}
            emptyView={<EmptyState header="Nothing to compare" description="Add at least two quotes first." />}
          />
          {data && data.rationale ? (
            <Stack space="space.050">
              <Text weight="bold">Rationale</Text>
              <Text>{data.rationale}</Text>
            </Stack>
          ) : null}
        </Stack>
      ) : null}
    </FormModal>
  );
};

/* ---------------------------------------------------------------------------
 * The panel itself
 * ------------------------------------------------------------------------- */

const App = () => {
  // The issue key comes from the Forge product context (architecture contract).
  const context = useProductContext();
  const issueKey: string | undefined = context && context.extension && context.extension.issue && context.extension.issue.key;

  // `version` bumps after every successful write so useService reloads.
  const [version, setVersion] = useState(0);
  const [me, setMe] = useState<WhoAmI | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ServiceError | null>(null);
  const [pickedQuote, setPickedQuote] = useState<{ label: string; value: string } | null>(null);

  // Wait for the context before calling the resolver (issueKey is undefined at first).
  const res = useService('getRequestStatus', { issueKey: issueKey || '' }, `${issueKey}-${version}`);

  useEffect(() => {
    callService('whoAmI', {}).then((r) => {
      if (r.ok) setMe(r.data);
    });
  }, []);

  if (!issueKey || (res.status === 'loading' && !res.data)) return <Loading label="Loading request" />;

  if (res.status === 'error' && !res.data) {
    // NOT_FOUND here simply means the work item is not a BuyDesk request.
    if (res.error && res.error.code === 'NOT_FOUND') {
      return (
        <EmptyState
          header="Not a BuyDesk request"
          description="This work item has no BuyDesk request. Ask the BuyDesk agent in Rovo to draft one."
        />
      );
    }
    return <ErrorBanner error={res.error} onRetry={res.reload} />;
  }

  const status = normalizeStatus(res.data);
  const { request, currency } = status;
  const viewer = deriveViewer(status, me);
  const actions = availableActions(request.state, viewer);
  const quotes = status.quotes;

  const closeDialog = () => {
    setDialog(null);
    setActionError(null);
    setPickedQuote(null);
  };
  const doneAndReload = () => {
    closeDialog();
    setVersion((v) => v + 1);
  };

  /** Run a confirmed action against the service and reload on success. */
  const runAction = async (action: ActionId, comment: string) => {
    setBusy(true);
    setActionError(null);
    const { method, payload } = buildActionCall(action, request.requestNo, {
      comment,
      selectedQuoteId: pickedQuote ? pickedQuote.value : request.selectedQuoteId,
    });
    const r = await callService(method, payload);
    setBusy(false);
    if (r.ok) doneAndReload();
    else setActionError(r.error);
  };

  /** Confirm and run "use this quote" (copies prices into the lines, FR-20). */
  const runSelectQuote = async () => {
    setBusy(true);
    setActionError(null);
    // Cast: only the select-quote confirmation calls this, so that dialog is the open one.
    const r = await callService('selectQuote', { requestNo: request.requestNo, quoteId: (dialog as SelectQuoteDialog).quote.id, confirm: true });
    setBusy(false);
    if (r.ok) doneAndReload();
    else setActionError(r.error);
  };

  const openAction = (action: ActionId) => {
    const modal = ACTION_META[action].modal;
    if (modal === 'confirm') setDialog({ type: 'confirm', action });
    else setDialog({ type: modal });
  };

  /* ---------- confirm dialog for submit/decide/etc. ---------- */
  let confirmDialog = null;
  if (dialog && dialog.type === 'confirm') {
    const action = dialog.action;
    const summary = describeAction(action, {
      requestNo: request.requestNo,
      total: request.total,
      currency,
      budget: status.budget,
    });
    const isDecision = action === 'approve' || action === 'reject' || action === 'request_changes';
    // Cancelling an APPROVED/ORDERED request needs a written reason (sent as `reason`).
    const cancelReason = action === 'cancel' && cancelNeedsReason(request.state);
    const needsComment = isDecision || action === 'accept_variance' || cancelReason;
    // Label shown above the comment box, depending on what the comment is for.
    let commentLabel: string | null = null;
    if (cancelReason) commentLabel = 'Reason for cancelling';
    else if (needsComment) commentLabel = action === 'approve' && status.budget.overBudget ? 'Override note' : 'Comment';
    // Submit and resubmit show the unmet policy rules (blocking) and warnings
    // BEFORE the person confirms; Confirm stays disabled while anything blocks.
    const isSubmit = action === 'submit' || action === 'resubmit';
    confirmDialog = (
      <ConfirmModal
        summary={summary}
        checks={isSubmit ? submitChecks(status) : null}
        commentLabel={commentLabel}
        commentRequired={action === 'accept_variance' || cancelReason ? true : commentRequired(action, status.budget.overBudget)}
        busy={busy}
        error={actionError}
        danger={action === 'reject' || action === 'cancel'}
        onCancel={closeDialog}
        onConfirm={(comment) => runAction(action, comment)}
      >
        {/* Let the requester choose which quote the submit is based on. */}
        {(action === 'submit' || action === 'resubmit') && quotes.length > 0 ? (
          <Stack space="space.050">
            <Text weight="bold">Quote to submit with (optional)</Text>
            <Select
              isClearable
              options={quotes.map((q) => ({ label: `${q.vendor} · ${formatMoney(q.total, currency)}`, value: q.id }))}
              onChange={(opt) => setPickedQuote(opt)}
              placeholder="Keep the current selection"
            />
          </Stack>
        ) : null}
      </ConfirmModal>
    );
  }

  /* ---------- select-quote confirmation ---------- */
  const selectQuoteDialog =
    dialog && dialog.type === 'select_quote' ? (
      <ConfirmModal
        summary={{
          title: `Use the ${dialog.quote.vendor} quote?`,
          lines: [
            `${request.requestNo}: ${formatMoney(dialog.quote.total, currency)} from ${dialog.quote.vendor}.`,
            'Effect: the quoted prices are copied into the request lines and the policy is re-checked.',
          ],
          confirmLabel: 'Use this quote',
        }}
        busy={busy}
        error={actionError}
        onCancel={closeDialog}
        onConfirm={runSelectQuote}
      />
    ) : null;

  return (
    <Stack space="space.200">
      {status.demoMode ? <DemoModeBanner /> : null}
      {/* ---------- Header ---------- */}
      <Inline space="space.200" shouldWrap alignBlock="center">
        <Heading size="medium" as="h2">
          {request.requestNo}
        </Heading>
        <StateLozenge state={request.state} />
        <Field label="Total">
          <Text weight="bold">{formatMoney(request.total, currency)}</Text>
        </Field>
        <Field label="Need by">
          <Text>{formatDate(request.needBy)}</Text>
        </Field>
        <Field label="Requester">
          <Person row={request} prefix="requester" />
        </Field>
        <Field label="Cost center">
          <Text>{request.costCenter || '-'}</Text>
        </Field>
      </Inline>

      {/* Reload errors keep the old data visible with a retry banner. */}
      {res.status === 'error' ? <ErrorBanner error={res.error} onRetry={res.reload} /> : null}

      {/* ---------- Action buttons (only valid ones render) ---------- */}
      {actions.length > 0 || canCompare(quotes.length) ? (
        <Inline space="space.100" shouldWrap>
          {actions.map((a) => (
            <Button key={a} appearance={ACTION_META[a].appearance} onClick={() => openAction(a)}>
              {ACTION_META[a].label}
            </Button>
          ))}
          {canCompare(quotes.length) ? <Button onClick={() => setDialog({ type: 'compare' })}>Compare quotes</Button> : null}
        </Inline>
      ) : (
        <Text color="color.text.subtle">No actions are available to you for a request in this state.</Text>
      )}

      <Section title="Budget">
        <BudgetStrip budget={status.budget} currency={currency} />
      </Section>

      <Section title="Policy">
        <PolicyBox policy={status.policy} />
      </Section>

      <Section title="Lines">
        <LinesTable lines={status.lines} currency={currency} />
      </Section>

      <Section title="Quotes">
        <QuotesTable
          quotes={quotes}
          currency={currency}
          selectedQuoteId={request.selectedQuoteId}
          canSelect={request.state === 'DRAFT' && viewer.isRequester}
          state={request.state}
          onSelect={(q) => setDialog({ type: 'select_quote', quote: q })}
        />
      </Section>

      <Section title="Approval trail">
        <ApprovalTrail approvals={status.approvals} />
      </Section>

      {status.match ? (
        <Section title="Match (after order)">
          <MatchBlock match={status.match} currency={currency} />
        </Section>
      ) : null}

      <Section title="Activity (last 10 events)">
        <ActivityList activity={status.activity} />
      </Section>

      {/* ---------- Dialogs ---------- */}
      {confirmDialog}
      {selectQuoteDialog}
      {dialog && dialog.type === 'add_quote' ? (
        <AddQuoteDialog requestNo={request.requestNo} onDone={doneAndReload} onCancel={closeDialog} />
      ) : null}
      {dialog && dialog.type === 'edit' ? <EditDialog status={status} onDone={doneAndReload} onCancel={closeDialog} /> : null}
      {dialog && dialog.type === 'receipt' ? <ReceiptDialog status={status} onDone={doneAndReload} onCancel={closeDialog} /> : null}
      {dialog && dialog.type === 'compare' ? (
        <CompareDialog requestNo={request.requestNo} currency={currency} onCancel={closeDialog} />
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
