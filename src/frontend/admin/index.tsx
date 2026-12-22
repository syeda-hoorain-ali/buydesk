/**
 * BuyDesk admin page (spec 9.3), visible to Jira administrators.
 *
 * Five setup steps (project, currency/periods, cost centers, policy, roles),
 * the MCP endpoint info box, and demo data buttons. Until all five steps are
 * saved every other BuyDesk action returns NOT_CONFIGURED.
 *
 * Each step saves with invoke('saveSettings', {step, payload}); the server
 * re-checks that the caller is an admin.
 */
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  DynamicTable,
  Heading,
  Inline,
  SectionMessage,
  Select,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Toggle,
  UserPicker,
} from '@forge/react';
import { callService, useService } from '../shared/hooks';
import { ConfirmModal, DemoModeBanner, ErrorBanner, Loading, TextInput } from '../shared/components';
import { formatMoney, parseAmount, roleLabel } from '../shared/format';
import {
  DEMO_ACCOUNT_ROLES,
  DEMO_MODE_LABEL,
  buildCostCentersPayload,
  buildDemoModePayload,
  buildPolicyPayload,
  buildRolesPayload,
  buildSeedPayload,
  currentPeriodLabel,
  setupProgress,
  validatePreviewAmount,
  validateCostCenters,
  validateCurrencyStep,
  validatePolicyStep,
  validateProjectStep,
  validateRolesStep,
} from '../shared/adminForm';
import type { SetStateAction } from 'react';
import type {
  AdminSettings,
  CostCenterRow,
  CostCenterSettings,
  CurrencyForm,
  CurrencySettings,
  DemoPeople,
  PeriodType,
  PolicyForm,
  PolicyPreview,
  PolicyPreviewForm,
  PolicySettings,
  ProjectForm,
  ProjectSettings,
  RoleSettings,
  RolesForm,
  SeedResult,
  ServiceError,
  SettingsView,
  SetupStep,
  SetupSteps,
  WhoAmI,
} from '../shared/types';

/** The form state of every step, by draft key. */
interface DraftForms {
  project: ProjectForm;
  currency: CurrencyForm;
  costCenters: CostCenterRow[];
  policy: PolicyForm;
  policyPreview: PolicyPreviewForm;
  roles: RolesForm;
}

/** Unsaved form state kept by the page; a form that was never touched is missing. */
type Drafts = Partial<DraftForms>;

/** Props every step form shares; `initial` is what the server has saved. */
interface StepProps<T> {
  initial: T;
  onSaved: () => void;
  drafts: Drafts;
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  help?: string;
  placeholder?: string;
}

/**
 * A labelled single-line input with an inline validation message.
 *
 * It is UNCONTROLLED (shared TextInput): the Textfield receives the starting
 * text once as `defaultValue`, and what the admin types is only REPORTED to
 * us through onChange, never sent back as `value`. Sending it back made
 * UI Kit drop or repeat keystrokes at normal typing speed ('PROC' became 'C').
 * `value` here is just the starting text.
 */
const Field = ({ label, value, onChange, error, help, placeholder }: FieldProps) => (
  <TextInput label={label} defaultValue={value} onChange={onChange} error={error} help={help} placeholder={placeholder} />
);

/**
 * useState that also remembers its value in `drafts` (an object owned by the
 * page), so text typed in one setup step is still there after switching to
 * another tab and back, even if UI Kit unmounts the hidden tab panel.
 *
 * @param drafts page-level store: { [key]: value }
 * @param key one entry per form
 * @param init builds the starting value from the saved settings
 */
const useDraft = <K extends keyof DraftForms>(drafts: Drafts, key: K, init: () => DraftForms[K]): [DraftForms[K], (next: SetStateAction<DraftForms[K]>) => void] => {
  const [value, setValue] = useState<DraftForms[K]>(() => (drafts && drafts[key] !== undefined ? drafts[key] : init()));
  const update = (next: SetStateAction<DraftForms[K]>) =>
    setValue((prev) => {
      const v = typeof next === 'function' ? next(prev) : next;
      if (drafts) drafts[key] = v; // remember for the next mount
      return v;
    });
  return [value, update];
};

interface SaveBarProps {
  onSave: () => void;
  busy: boolean;
  saved: boolean;
  error: ServiceError | null;
  errors: string[];
}

/** Save button row plus the result of the last save. */
const SaveBar = ({ onSave, busy, saved, error, errors }: SaveBarProps) => (
  <Stack space="space.100">
    {errors && errors.length ? (
      <SectionMessage appearance="error" title="✖ Please fix these fields">
        <Stack space="space.050">
          {errors.map((m) => (
            <Text key={m}>{m}</Text>
          ))}
        </Stack>
      </SectionMessage>
    ) : null}
    {error ? <ErrorBanner error={error} /> : null}
    {saved ? <Text color="color.text.success">✔ Saved.</Text> : null}
    <Inline>
      <Button appearance="primary" onClick={onSave} isDisabled={busy}>
        {busy ? 'Saving…' : 'Save this step'}
      </Button>
    </Inline>
  </Stack>
);

/**
 * Shared save logic for one step: validate, call saveSettings, report result.
 */
const useStepSave = (step: SetupStep, validate: () => string[], build: () => object, onSaved: () => void) => {
  const [state, setState] = useState<Omit<SaveBarProps, 'onSave'>>({ busy: false, saved: false, error: null, errors: [] });
  const save = async () => {
    const errors = validate();
    if (errors.length) {
      setState({ busy: false, saved: false, error: null, errors });
      return;
    }
    setState({ busy: true, saved: false, error: null, errors: [] });
    const res = await callService('saveSettings', { step, payload: build() });
    if (res.ok) {
      setState({ busy: false, saved: true, error: null, errors: [] });
      onSaved();
    } else {
      setState({ busy: false, saved: false, error: res.error, errors: [] });
    }
  };
  return { ...state, save };
};

/* ---------------------------------------------------------------------------
 * Step 1: Project
 * ------------------------------------------------------------------------- */
const ProjectStep = ({ initial, onSaved, drafts }: StepProps<Partial<ProjectSettings>>) => {
  const [f, setF] = useDraft(drafts, 'project', () => ({ projectKey: initial.projectKey || '', workType: initial.workType || 'Task' }));
  const s = useStepSave('project', () => validateProjectStep(f), () => ({ projectKey: f.projectKey.trim().toUpperCase(), workType: f.workType.trim() }), onSaved);
  return (
    <Stack space="space.150">
      <Text>Choose the Jira project and work type BuyDesk uses for its request work items.</Text>
      <Field label="Project key" value={f.projectKey} onChange={(v) => setF((p) => ({ ...p, projectKey: v }))} placeholder="e.g. PROC" />
      <Field label="Work type" value={f.workType} onChange={(v) => setF((p) => ({ ...p, workType: v }))} help="Must exist in the project, e.g. Task." />
      <SaveBar onSave={s.save} busy={s.busy} saved={s.saved} error={s.error} errors={s.errors} />
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Step 2: Currency and periods
 * ------------------------------------------------------------------------- */
const PERIOD_OPTIONS: { label: string; value: PeriodType }[] = [
  { label: 'Quarter', value: 'quarter' },
  { label: 'Month', value: 'month' },
];

const CurrencyStep = ({ initial, onSaved, drafts }: StepProps<Partial<CurrencySettings>>) => {
  const [f, setF] = useDraft(drafts, 'currency', () => ({ code: initial.code || 'USD', periodType: initial.periodType || 'quarter', firstPeriod: initial.firstPeriod || '' }));
  const s = useStepSave('currency', () => validateCurrencyStep(f), () => ({ code: f.code.trim().toUpperCase(), periodType: f.periodType, firstPeriod: f.firstPeriod.trim() }), onSaved);
  return (
    <Stack space="space.150">
      <Text>All amounts are shown and entered in this currency. Budgets reset every period.</Text>
      <Field label="Currency code" value={f.code} onChange={(v) => setF((p) => ({ ...p, code: v }))} help="ISO 4217, e.g. USD, EUR, GBP." />
      <Stack space="space.050">
        <Text weight="bold">Period type</Text>
        <Select options={PERIOD_OPTIONS} value={PERIOD_OPTIONS.find((o) => o.value === f.periodType)} onChange={(o: { value: PeriodType }) => setF((p) => ({ ...p, periodType: o.value }))} />
      </Stack>
      <Field label="First period starts on" value={f.firstPeriod} onChange={(v) => setF((p) => ({ ...p, firstPeriod: v }))} placeholder="YYYY-MM-DD" />
      <SaveBar onSave={s.save} busy={s.busy} saved={s.saved} error={s.error} errors={s.errors} />
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Step 3: Cost centers
 * ------------------------------------------------------------------------- */
// `saved` marks rows the server already knows; removing one deactivates it on the server.
// `uid` is a stable React key: the inputs are uncontrolled, so a row must keep
// its own inputs when a row above it is removed (an index key would shift them).
let nextRowUid = 0;
const rowUid = () => {
  nextRowUid += 1;
  return `row-${nextRowUid}`;
};
/** A new, empty cost center row; its budget period starts as the current period. */
const blankCenter = (period = '') => ({ uid: rowUid(), code: '', name: '', ownerAccountId: '', financeAccountId: '', groups: '' as const, budget: '', period, saved: false });

const CostCentersStep = ({ initial, currency, period, onSaved, drafts }: StepProps<CostCenterSettings[]> & { currency: string; period: string }) => {
  const [rows, setRows] = useDraft(drafts, 'costCenters', () =>
    (initial.length ? initial : [blankCenter(period)]).map((c) => ({
      uid: rowUid(),
      code: c.code || '',
      name: c.name || '',
      ownerAccountId: c.ownerAccountId || '',
      financeAccountId: c.financeAccountId || '',
      groups: (c.groups || []).join(', '),
      budget: c.budget === undefined || c.budget === null ? '' : String(c.budget),
      // The budget period getSettings reported (the current one, e.g. 2026-Q4).
      period: c.period || period || '',
      // A brand-new install shows one blank row that the server does not know yet.
      saved: c.saved !== false,
    }))
  );
  // uid of a saved row the admin asked to remove (waits for confirmation). Not its
  // index: after `await`, UI Kit may render between two state updates, and an index
  // would then point past the end of the shortened list and crash the page.
  const [removing, setRemoving] = useState<string | null>(null);
  const removingRow = rows.find((r) => r.uid === removing);
  const [removeState, setRemoveState] = useState<{ busy: boolean; error: ServiceError | null }>({ busy: false, error: null });
  const setRow = (i: number, k: Exclude<keyof CostCenterRow, 'uid' | 'saved'>) => (v: string) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));
  const s = useStepSave(
    'costCenters',
    () => validateCostCenters(rows),
    () => buildCostCentersPayload(rows),
    () => {
      // The server knows these rows now, so removing one must go through the server too.
      // Match by uid: a row added while the save was running is still unsaved.
      const sent = new Set(rows.map((r) => r.uid));
      setRows((prev) => prev.map((r) => (sent.has(r.uid) ? { ...r, saved: true } : r)));
      onSaved();
    }
  );

  /**
   * Remove a row. A row that was never saved only disappears from the form.
   * A saved row must also disappear on the server, so we save the remaining
   * list straight away: the server deactivates every code that is missing.
   * (Deactivated cost centers keep their history; no request is deleted.)
   */
  const removeRow = (row: CostCenterRow) => {
    if (!row.saved) {
      setRows((prev) => prev.filter((r) => r.uid !== row.uid));
      return;
    }
    setRemoveState({ busy: false, error: null });
    setRemoving(row.uid);
  };
  const confirmRemove = async () => {
    const remaining = rows.filter((r) => r.uid !== removing);
    const errors = validateCostCenters(remaining);
    if (errors.length) {
      setRemoveState({ busy: false, error: { code: 'VALIDATION', message: `Fix the other cost centers first: ${errors.join(' ')}` } });
      return;
    }
    setRemoveState({ busy: true, error: null });
    const res = await callService('saveSettings', { step: 'costCenters', payload: buildCostCentersPayload(remaining) });
    if (!res.ok) {
      setRemoveState({ busy: false, error: res.error });
      return;
    }
    setRows(remaining.map((r) => ({ ...r, saved: true }))); // the whole list was just saved
    setRemoving(null);
    setRemoveState({ busy: false, error: null });
    onSaved();
  };
  return (
    <Stack space="space.200">
      <Text>
        Each cost center has an owner (step 1 approver), an optional Finance approver, Jira groups whose members default to it, and a budget per period in {currency}.
      </Text>
      {rows.map((r, i) => (
        <Stack key={r.uid} space="space.100">
          <Heading size="small" as="h3">
            Cost center {i + 1}
          </Heading>
          <Inline space="space.100" shouldWrap>
            <Field label="Code" value={r.code} onChange={setRow(i, 'code')} placeholder="DESIGN" />
            <Field label="Name" value={r.name} onChange={setRow(i, 'name')} />
            <Field label={`Budget per period (${currency})`} value={r.budget} onChange={setRow(i, 'budget')} />
            <Field label="Budget period" value={r.period} onChange={setRow(i, 'period')} placeholder={period} help={`Blank = the current period (${period}).`} />
          </Inline>
          <Inline space="space.100" shouldWrap>
            <UserPicker
              label="Owner"
              name={`owner-${i}`}
              defaultValue={r.ownerAccountId || undefined}
              onChange={(u) => setRow(i, 'ownerAccountId')(u ? u.id : '')}
            />
            <UserPicker
              label="Finance approver (optional)"
              name={`finance-${i}`}
              defaultValue={r.financeAccountId || undefined}
              onChange={(u) => setRow(i, 'financeAccountId')(u ? u.id : '')}
            />
          </Inline>
          <Field label="Jira groups (comma separated)" value={r.groups} onChange={setRow(i, 'groups')} help="Members of these groups default to this cost center." />
          {rows.length > 1 ? (
            <Inline>
              <Button appearance="subtle" onClick={() => removeRow(r)}>
                Remove cost center {i + 1}
              </Button>
            </Inline>
          ) : null}
        </Stack>
      ))}
      <Inline>
        <Button onClick={() => setRows((prev) => [...prev, blankCenter(period)])}>Add cost center</Button>
      </Inline>
      <SaveBar onSave={s.save} busy={s.busy} saved={s.saved} error={s.error} errors={s.errors} />
      {removingRow ? (
        <ConfirmModal
          summary={{
            title: `Remove cost center ${removingRow.code || rows.indexOf(removingRow) + 1}?`,
            lines: [
              'Effect: the cost center is deactivated now and can no longer be chosen for new requests.',
              'Existing requests and their history are kept. Other unsaved edits on this tab are saved too.',
            ],
            confirmLabel: 'Remove and save',
          }}
          busy={removeState.busy}
          error={removeState.error}
          danger
          onCancel={() => setRemoving(null)}
          onConfirm={confirmRemove}
        />
      ) : null}
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Step 4: Policy (editable thresholds + preview)
 * ------------------------------------------------------------------------- */
const PolicyStep = ({ initial, currency, centers, onSaved, drafts }: StepProps<Partial<PolicySettings>> & { currency: string; centers: CostCenterSettings[] }) => {
  const [f, setF] = useDraft(drafts, 'policy', () => ({
    financeAbove: String(initial.financeAbove ?? 5000),
    executiveAbove: String(initial.executiveAbove ?? 25000),
    securityCategories: (initial.securityCategories || ['Software', 'SaaS']).join(', '),
    twoQuotesAbove: String(initial.twoQuotesAbove ?? 2000),
    threeQuotesAbove: String(initial.threeQuotesAbove ?? 10000),
    needByWarnDays: String(initial.needByWarnDays ?? 7),
    duplicateWindowDays: String(initial.duplicateWindowDays ?? 7),
  }));
  const set = (k: keyof PolicyForm) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const s = useStepSave('policy', () => validatePolicyStep(f), () => buildPolicyPayload(f), onSaved);

  // Preview box: asks the server what a given amount would require.
  const [pv, setPv] = useDraft(drafts, 'policyPreview', () => ({ amount: '', costCenter: centers[0] ? centers[0].code : '', category: '' }));
  const [pvState, setPvState] = useState<{ busy: boolean; data: PolicyPreview | null; error: ServiceError | null }>({ busy: false, data: null, error: null });
  const preview = async () => {
    const amountError = validatePreviewAmount(pv.amount);
    if (amountError) {
      setPvState({ busy: false, data: null, error: { code: 'VALIDATION', message: amountError } });
      return;
    }
    const amount = parseAmount(pv.amount);
    setPvState({ busy: true, data: null, error: null });
    const res = await callService('checkPolicy', { costCenter: pv.costCenter, totalAmount: amount, category: pv.category.trim() || undefined, quoteCount: 0 });
    setPvState({ busy: false, data: res.ok ? res.data : null, error: res.ok ? null : res.error });
  };
  const centerOptions = centers.map((c) => ({ label: c.name || c.code, value: c.code }));
  const d = pvState.data;

  return (
    <Stack space="space.200">
      <Text>Defaults follow spec section 8.1. Every threshold is in {currency}. Owner approval always applies above 0.</Text>
      <Inline space="space.100" shouldWrap>
        <Field label="Finance approval above" value={f.financeAbove} onChange={set('financeAbove')} help="Also required whenever a request is over its remaining budget." />
        <Field label="Executive approval above" value={f.executiveAbove} onChange={set('executiveAbove')} />
        <Field label="Two quotes required above" value={f.twoQuotesAbove} onChange={set('twoQuotesAbove')} />
        <Field label="Three quotes required above" value={f.threeQuotesAbove} onChange={set('threeQuotesAbove')} />
      </Inline>
      <Inline space="space.100" shouldWrap>
        <Field label="Need-by warning (days)" value={f.needByWarnDays} onChange={set('needByWarnDays')} />
        <Field label="Duplicate window (days)" value={f.duplicateWindowDays} onChange={set('duplicateWindowDays')} />
        <Field label="Security review categories" value={f.securityCategories} onChange={set('securityCategories')} help="Comma separated, e.g. Software, SaaS." />
      </Inline>
      <SaveBar onSave={s.save} busy={s.busy} saved={s.saved} error={s.error} errors={s.errors} />

      <Stack space="space.100">
        <Heading size="small" as="h3">
          Preview
        </Heading>
        <Text color="color.text.subtle">Preview uses the saved policy. Save first if you changed a threshold. Nothing is written.</Text>
        <Inline space="space.100" shouldWrap alignBlock="end">
          <Field label="Amount" value={pv.amount} onChange={(v) => setPv((p) => ({ ...p, amount: v }))} />
          <Stack space="space.050">
            <Text weight="bold">Cost center</Text>
            <Select
              options={centerOptions}
              value={centerOptions.find((o) => o.value === pv.costCenter) || null}
              onChange={(o: { value: string }) => setPv((p) => ({ ...p, costCenter: o.value }))}
              placeholder="Choose"
            />
          </Stack>
          <Field label="Category (optional)" value={pv.category} onChange={(v) => setPv((p) => ({ ...p, category: v }))} />
          <Button onClick={preview} isDisabled={pvState.busy}>
            {pvState.busy ? 'Checking…' : 'Preview steps'}
          </Button>
        </Inline>
        {pvState.error ? <ErrorBanner error={pvState.error} /> : null}
        {d ? (
          <Stack space="space.050">
            <Text weight="bold">
              Approval steps for {formatMoney(parseAmount(pv.amount), currency)}:{' '}
              {(d.steps || []).map((x) => (typeof x === 'string' ? roleLabel(x) : x.label || roleLabel(x.role))).join(' → ') || 'none'}
            </Text>
            <Text>Quotes required: {d.quotesRequired ?? 0}</Text>
            {d.overrideNoteRequired ? <Text>⚠ An override note is required on approval (over budget).</Text> : null}
            {(d.violations || []).map((v, i) => (
              <Text key={`v-${i}`} color="color.text.danger">
                ⛔ {v.message}
              </Text>
            ))}
            {(d.warnings || []).map((w, i) => (
              <Text key={`w-${i}`} color="color.text.warning">
                ⚠ {w.message}
              </Text>
            ))}
          </Stack>
        ) : null}
      </Stack>
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Step 5: Roles
 * ------------------------------------------------------------------------- */
const RolesStep = ({ initial, onSaved, drafts, demoMode }: StepProps<Partial<RoleSettings>> & { demoMode: boolean }) => {
  const [f, setF] = useDraft(drafts, 'roles', () => ({
    procurementGroup: initial.procurementGroup || '',
    financeGroup: initial.financeGroup || '',
    defaultFinanceAccountId: initial.defaultFinanceAccountId || '',
    securityAccountId: initial.securityAccountId || '',
    executiveAccountId: initial.executiveAccountId || '',
    reminderHours: String(initial.reminderHours ?? 48),
    matchTolerancePct: String(initial.matchTolerancePct ?? 2),
  }));
  const set = (k: keyof RolesForm) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const s = useStepSave(
    'roles',
    () => validateRolesStep(f),
    () => buildRolesPayload(f),
    onSaved
  );
  const picker = (label: string, key: 'defaultFinanceAccountId' | 'securityAccountId' | 'executiveAccountId') => (
    <UserPicker label={label} name={key} defaultValue={f[key] || undefined} onChange={(u) => set(key)(u ? u.id : '')} />
  );
  return (
    <Stack space="space.150">
      <Inline space="space.100" shouldWrap>
        <Field label="Procurement officers (Jira group)" value={f.procurementGroup} onChange={set('procurementGroup')} />
        <Field label="Finance (Jira group, optional)" value={f.financeGroup} onChange={set('financeGroup')} />
      </Inline>
      <Inline space="space.100" shouldWrap>
        {picker('Default Finance approver', 'defaultFinanceAccountId')}
        {picker('Security approver (optional)', 'securityAccountId')}
        {picker('Executive approver (optional)', 'executiveAccountId')}
      </Inline>
      <Inline space="space.100" shouldWrap>
        <Field label="Approval reminder after (hours)" value={f.reminderHours} onChange={set('reminderHours')} />
        <Field label="Match tolerance on value (%)" value={f.matchTolerancePct} onChange={set('matchTolerancePct')} help="Quantity tolerance is always 0." />
      </Inline>
      <SaveBar onSave={s.save} busy={s.busy} saved={s.saved} error={s.error} errors={s.errors} />
      <DemoModeToggle enabled={demoMode} onChanged={onSaved} />
    </Stack>
  );
};

/**
 * Demo mode switch (admin only; the server re-checks and audits it). It saves
 * straight away with saveSettings {step: 'demoMode'}; it is not one of the
 * five setup steps. Off by default: segregation of duties (spec 11.2) applies.
 */
const DemoModeToggle = ({ enabled, onChanged }: { enabled: boolean; onChanged: () => void }) => {
  const [state, setState] = useState<{ busy: boolean; error: ServiceError | null }>({ busy: false, error: null });
  const flip = async () => {
    setState({ busy: true, error: null });
    const res = await callService('saveSettings', buildDemoModePayload(!enabled));
    setState({ busy: false, error: res.ok ? null : res.error });
    if (res.ok) onChanged();
  };
  return (
    <Stack space="space.100">
      <Heading size="small" as="h3">
        Demo mode
      </Heading>
      <Inline space="space.100" alignBlock="center">
        <Toggle id="buydesk-demo-mode" label={DEMO_MODE_LABEL} isChecked={enabled === true} isDisabled={state.busy} onChange={flip} />
        <Text>{DEMO_MODE_LABEL}.</Text>
      </Inline>
      <Text size="small" color="color.text.subtle">
        {enabled ? 'On: every decision that relies on it is marked demo_mode in the audit trail.' : 'Off: a requester can never approve, order or receive their own request.'}
      </Text>
      {state.error ? <ErrorBanner error={state.error} /> : null}
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * MCP + demo data boxes
 * ------------------------------------------------------------------------- */
const McpBox = ({ endpoint }: { endpoint?: string }) => (
  <Stack space="space.100">
    <Heading size="small" as="h3">
      MCP endpoint
    </Heading>
    <Text>External MCP clients (for example Claude Code) connect to this install at:</Text>
    {endpoint ? <Code>{endpoint}</Code> : <Text color="color.text.subtle">The endpoint is not available yet. Deploy and install the app, then reload.</Text>}
    <Text>1. In Atlassian Administration, open Apps → AI settings → Model Context Protocol and enable the BuyDesk tools.</Text>
    <Text>2. Add the endpoint above as a remote MCP server in your client and sign in with your Atlassian account.</Text>
    <Text size="small" color="color.text.subtle">
      MCP tools can ask and prepare drafts only. Submitting, approving and ordering stay with people.
    </Text>
  </Stack>
);

const DemoBox = ({ onChanged, disabled, demoMode }: { onChanged: () => void; disabled: boolean; demoMode: boolean }) => {
  const [action, setAction] = useState<'seed' | 'remove' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ServiceError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // seedDemoData's answer: tells us when every demo role is the same account.
  const [seedResult, setSeedResult] = useState<SeedResult | null>(null);
  // Demo people: role key -> accountId. Empty roles are filled with the current admin by the server.
  const [people, setPeople] = useState<DemoPeople>({});

  const run = async () => {
    setBusy(true);
    setError(null);
    const res = action === 'seed' ? await callService('seedDemoData', buildSeedPayload(people)) : await callService('removeDemoData', {});
    setBusy(false);
    if (res.ok) {
      setDone(action === 'seed' ? '✔ Demo data loaded.' : '✔ Demo data removed.');
      // Cast: `res` may come from either resolver; for 'seed' it is seedDemoData's answer.
      setSeedResult(action === 'seed' ? (res.data as SeedResult) : null);
      setAction(null);
      onChanged();
    } else {
      setError(res.error);
    }
  };

  const summary =
    action === 'seed'
      ? { title: 'Load demo data?', lines: ['Effect: adds the demo cost centers, budgets and BD-0001 to BD-0008 style requests to an empty install.', 'Dates are computed from today.'], confirmLabel: 'Load demo data' }
      : { title: 'Remove demo data?', lines: ['Effect: deletes every demo row. Real requests are not touched.'], confirmLabel: 'Remove demo data' };

  return (
    <Stack space="space.100">
      <Heading size="small" as="h3">
        Demo data
      </Heading>
      <Text>Load sample cost centers and requests for a demo, or remove them again.</Text>
      <Text color="color.text.subtle">Choose who plays each demo role. Any role left empty is played by you.</Text>
      <Inline space="space.100" shouldWrap>
        {DEMO_ACCOUNT_ROLES.map(({ key, label }) => (
          <UserPicker
            key={key}
            label={`${label} (optional)`}
            name={`demo-${key}`}
            placeholder="You"
            onChange={(u) => setPeople((p) => ({ ...p, [key]: u && u.id ? u.id : '' }))}
          />
        ))}
      </Inline>
      <Inline space="space.100">
        <Button onClick={() => setAction('seed')} isDisabled={disabled}>
          Load demo data
        </Button>
        <Button appearance="warning" onClick={() => setAction('remove')} isDisabled={disabled}>
          Remove demo data
        </Button>
      </Inline>
      {disabled ? <Text color="color.text.subtle">Finish the five setup steps first.</Text> : null}
      {done ? <Text color="color.text.success">{done}</Text> : null}
      {/* Seeding never turns demo mode on by itself; when one account plays
          every role, offer the switch right here. */}
      {seedResult && seedResult.singleAccount ? (
        <SectionMessage appearance="information" title="ℹ One account plays every demo role">
          <Stack space="space.100">
            <Text>
              {seedResult.message ||
                'To take a request through approval, PO and receipt with this one account, turn on demo mode.'}
            </Text>
            <DemoModeToggle enabled={demoMode} onChanged={onChanged} />
          </Stack>
        </SectionMessage>
      ) : null}
      {action ? <ConfirmModal summary={summary} busy={busy} error={error} danger={action === 'remove'} onCancel={() => { setAction(null); setError(null); }} onConfirm={run} /> : null}
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Page
 * ------------------------------------------------------------------------- */
const STEP_DEFS: { key: SetupStep; title: string }[] = [
  { key: 'project', title: 'Project' },
  { key: 'currency', title: 'Currency and periods' },
  { key: 'costCenters', title: 'Cost centers' },
  { key: 'policy', title: 'Policy' },
  { key: 'roles', title: 'Roles' },
];

const App = () => {
  const [version, setVersion] = useState(0);
  const settingsRes = useService('getSettings', {}, String(version));
  const statusRes = useService('getSetupStatus', {}, String(version));
  const [me, setMe] = useState<WhoAmI | null>(null);
  // Unsaved text of every step, kept while the admin moves between tabs.
  const drafts = useRef<Drafts>({});
  // Bumped when demo data is loaded or removed: the step forms are rebuilt
  // from the server's new settings (and the drafts are dropped).
  const [formEpoch, setFormEpoch] = useState(0);
  useEffect(() => {
    callService('whoAmI', {}).then((r) => r.ok && setMe(r.data));
  }, []);

  if ((settingsRes.status === 'loading' && !settingsRes.data) || (statusRes.status === 'loading' && !statusRes.data)) {
    return <Loading label="Loading settings" />;
  }
  // FORBIDDEN here means the caller is not an admin (the page is admin-only anyway).
  if (settingsRes.status === 'error' && !settingsRes.data) return <ErrorBanner error={settingsRes.error} onRetry={settingsRes.reload} />;

  const data: Partial<SettingsView> = settingsRes.data || {};
  const settings: Partial<AdminSettings> = data.settings || {};
  const steps: SetupSteps = (statusRes.data && statusRes.data.steps) || {};
  const progress = setupProgress(steps);
  const currency = (settings.currency && settings.currency.code) || 'USD';
  const reloadAll = () => setVersion((v) => v + 1);
  // After seeding or removing demo data the saved settings changed underneath the forms.
  const reloadForms = () => {
    drafts.current = {};
    setFormEpoch((n) => n + 1);
    reloadAll();
  };
  // Current budget period from the server (today + period type), with a local fallback.
  const periodType = data.periodType || (settings.currency && settings.currency.periodType) || 'quarter';
  const period = data.period || currentPeriodLabel(periodType);
  const label = (def: { key: SetupStep; title: string }) => `${steps[def.key] ? '✔' : '○'} ${def.title}`;

  return (
    <Stack space="space.300">
      <Heading size="large" as="h1">
        BuyDesk administration
      </Heading>

      {data.demoMode ? <DemoModeBanner /> : null}

      {!progress.complete ? (
        <SectionMessage appearance="warning" title="⚠ Setup is not complete">
          <Text>
            {progress.done} of {progress.total} steps are done. Until all five are saved, every BuyDesk action returns NOT_CONFIGURED. Still to do: {progress.missing.join(', ')}.
          </Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="success" title="✔ Setup is complete">
          <Text>All five steps are saved. You can still change any step below.</Text>
        </SectionMessage>
      )}

      {data.rovoEnabled === false ? (
        <SectionMessage appearance="information" title="ℹ Rovo is turned off for this site">
          <Text>
            The BuyDesk agent needs Rovo. Without it, requests still work from the issue panel and the global page. External MCP clients are unaffected.
          </Text>
        </SectionMessage>
      ) : null}

      {statusRes.status === 'error' ? <ErrorBanner error={statusRes.error} onRetry={statusRes.reload} /> : null}
      {me && me.isAdmin === false ? (
        <SectionMessage appearance="warning" title="⚠ You are not a Jira administrator">
          <Text>You can read settings, but saving will be refused by the server.</Text>
        </SectionMessage>
      ) : null}

      <Tabs id="buydesk-admin-steps">
        <TabList>
          {STEP_DEFS.map((def, i) => (
            <Tab key={def.key}>{`${i + 1} ${label(def)}`}</Tab>
          ))}
        </TabList>
        <TabPanel>
          <ProjectStep key={`project-${formEpoch}`} initial={settings.project || {}} onSaved={reloadAll} drafts={drafts.current} />
        </TabPanel>
        <TabPanel>
          <CurrencyStep key={`currency-${formEpoch}`} initial={settings.currency || {}} onSaved={reloadAll} drafts={drafts.current} />
        </TabPanel>
        <TabPanel>
          <CostCentersStep
            key={`cc-${formEpoch}`}
            initial={settings.costCenters || []}
            currency={currency}
            period={period}
            onSaved={reloadAll}
            drafts={drafts.current}
          />
        </TabPanel>
        <TabPanel>
          <PolicyStep
            key={`policy-${formEpoch}`}
            initial={settings.policy || {}}
            currency={currency}
            centers={settings.costCenters || []}
            onSaved={reloadAll}
            drafts={drafts.current}
          />
        </TabPanel>
        <TabPanel>
          <RolesStep key={`roles-${formEpoch}`} initial={settings.roles || {}} onSaved={reloadAll} drafts={drafts.current} demoMode={data.demoMode === true} />
        </TabPanel>
      </Tabs>

      <McpBox endpoint={data.mcpEndpoint} />
      <DemoBox onChanged={reloadForms} disabled={!progress.complete} demoMode={data.demoMode === true} />
      <DynamicTable
        label="Setup checklist"
        head={{ cells: [{ key: 'step', content: 'Step' }, { key: 'status', content: 'Status' }] }}
        rows={STEP_DEFS.map((def, i) => ({
          key: def.key,
          cells: [
            { key: `${def.key}-n`, content: `${i + 1}. ${def.title}` },
            { key: `${def.key}-s`, content: steps[def.key] ? '✔ Done' : '○ Not done' },
          ],
        }))}
      />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
