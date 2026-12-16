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
import React, { useEffect, useState } from 'react';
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
  Textfield,
  UserPicker,
} from '@forge/react';
import { callService, useService } from '../shared/hooks.js';
import { ConfirmModal, ErrorBanner, Loading } from '../shared/components.jsx';
import { formatMoney, parseAmount, roleLabel } from '../shared/format.js';
import {
  DEMO_ACCOUNT_ROLES,
  buildCostCentersPayload,
  buildPolicyPayload,
  buildRolesPayload,
  buildSeedPayload,
  setupProgress,
  validatePreviewAmount,
  validateCostCenters,
  validateCurrencyStep,
  validatePolicyStep,
  validateProjectStep,
  validateRolesStep,
} from '../shared/adminForm.js';

/** A labelled single-line input with an inline validation message. */
const Field = ({ label, value, onChange, error, help, placeholder }) => (
  <Stack space="space.050">
    <Text weight="bold">{label}</Text>
    <Textfield value={value === undefined || value === null ? '' : String(value)} placeholder={placeholder} isInvalid={Boolean(error)} onChange={(e) => onChange(e.target.value)} />
    {help ? <Text size="small" color="color.text.subtle">{help}</Text> : null}
    {error ? <Text color="color.text.danger">✖ {error}</Text> : null}
  </Stack>
);

/** Save button row plus the result of the last save. */
const SaveBar = ({ onSave, busy, saved, error, errors }) => (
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
 * @returns {{busy,saved,error,errors,save}}
 */
const useStepSave = (step, validate, build, onSaved) => {
  const [state, setState] = useState({ busy: false, saved: false, error: null, errors: [] });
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
const ProjectStep = ({ initial, onSaved }) => {
  const [f, setF] = useState({ projectKey: initial.projectKey || '', workType: initial.workType || 'Task' });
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
const PERIOD_OPTIONS = [
  { label: 'Quarter', value: 'quarter' },
  { label: 'Month', value: 'month' },
];

const CurrencyStep = ({ initial, onSaved }) => {
  const [f, setF] = useState({ code: initial.code || 'USD', periodType: initial.periodType || 'quarter', firstPeriod: initial.firstPeriod || '' });
  const s = useStepSave('currency', () => validateCurrencyStep(f), () => ({ code: f.code.trim().toUpperCase(), periodType: f.periodType, firstPeriod: f.firstPeriod.trim() }), onSaved);
  return (
    <Stack space="space.150">
      <Text>All amounts are shown and entered in this currency. Budgets reset every period.</Text>
      <Field label="Currency code" value={f.code} onChange={(v) => setF((p) => ({ ...p, code: v }))} help="ISO 4217, e.g. USD, EUR, GBP." />
      <Stack space="space.050">
        <Text weight="bold">Period type</Text>
        <Select options={PERIOD_OPTIONS} value={PERIOD_OPTIONS.find((o) => o.value === f.periodType)} onChange={(o) => setF((p) => ({ ...p, periodType: o.value }))} />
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
const blankCenter = () => ({ code: '', name: '', ownerAccountId: '', financeAccountId: '', groups: '', budget: '', period: '', saved: false });

const CostCentersStep = ({ initial, currency, onSaved }) => {
  const [rows, setRows] = useState(
    (initial.length ? initial : [blankCenter()]).map((c) => ({
      code: c.code || '',
      name: c.name || '',
      ownerAccountId: c.ownerAccountId || '',
      financeAccountId: c.financeAccountId || '',
      groups: (c.groups || []).join(', '),
      budget: c.budget === undefined || c.budget === null ? '' : String(c.budget),
      period: c.period || '', // the budget period getSettings reported, e.g. 2027-Q1
      saved: true,
    }))
  );
  // Index of a saved row the admin asked to remove (waits for confirmation).
  const [removing, setRemoving] = useState(null);
  const [removeState, setRemoveState] = useState({ busy: false, error: null });
  const setRow = (i, k) => (v) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));
  const s = useStepSave(
    'costCenters',
    () => validateCostCenters(rows),
    () => buildCostCentersPayload(rows),
    onSaved
  );

  /**
   * Remove a row. A row that was never saved only disappears from the form.
   * A saved row must also disappear on the server, so we save the remaining
   * list straight away: the server deactivates every code that is missing.
   * (Deactivated cost centers keep their history; no request is deleted.)
   */
  const removeRow = (i) => {
    if (!rows[i].saved) {
      setRows((prev) => prev.filter((_, idx) => idx !== i));
      return;
    }
    setRemoveState({ busy: false, error: null });
    setRemoving(i);
  };
  const confirmRemove = async () => {
    const remaining = rows.filter((_, idx) => idx !== removing);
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
    setRows(remaining);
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
        <Stack key={`cc-${i}`} space="space.100">
          <Heading size="small" as="h3">
            Cost center {i + 1}
          </Heading>
          <Inline space="space.100" shouldWrap>
            <Field label="Code" value={r.code} onChange={setRow(i, 'code')} placeholder="DESIGN" />
            <Field label="Name" value={r.name} onChange={setRow(i, 'name')} />
            <Field label={`Budget per period (${currency})`} value={r.budget} onChange={setRow(i, 'budget')} />
            <Field label="Budget period" value={r.period} onChange={setRow(i, 'period')} placeholder="2027-Q1" help="Blank = the current period." />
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
              <Button appearance="subtle" onClick={() => removeRow(i)}>
                Remove cost center {i + 1}
              </Button>
            </Inline>
          ) : null}
        </Stack>
      ))}
      <Inline>
        <Button onClick={() => setRows((prev) => [...prev, blankCenter()])}>Add cost center</Button>
      </Inline>
      <SaveBar onSave={s.save} busy={s.busy} saved={s.saved} error={s.error} errors={s.errors} />
      {removing !== null ? (
        <ConfirmModal
          summary={{
            title: `Remove cost center ${rows[removing].code || removing + 1}?`,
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
const PolicyStep = ({ initial, currency, centers, onSaved }) => {
  const [f, setF] = useState({
    financeAbove: String(initial.financeAbove ?? 5000),
    executiveAbove: String(initial.executiveAbove ?? 25000),
    securityCategories: (initial.securityCategories || ['Software', 'SaaS']).join(', '),
    twoQuotesAbove: String(initial.twoQuotesAbove ?? 2000),
    threeQuotesAbove: String(initial.threeQuotesAbove ?? 10000),
    needByWarnDays: String(initial.needByWarnDays ?? 7),
    duplicateWindowDays: String(initial.duplicateWindowDays ?? 7),
  });
  const set = (k) => (v) => setF((p) => ({ ...p, [k]: v }));
  const s = useStepSave('policy', () => validatePolicyStep(f), () => buildPolicyPayload(f), onSaved);

  // Preview box: asks the server what a given amount would require.
  const [pv, setPv] = useState({ amount: '', costCenter: centers[0] ? centers[0].code : '', category: '' });
  const [pvState, setPvState] = useState({ busy: false, data: null, error: null });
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
              onChange={(o) => setPv((p) => ({ ...p, costCenter: o.value }))}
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
const RolesStep = ({ initial, onSaved }) => {
  const [f, setF] = useState({
    procurementGroup: initial.procurementGroup || '',
    financeGroup: initial.financeGroup || '',
    defaultFinanceAccountId: initial.defaultFinanceAccountId || '',
    securityAccountId: initial.securityAccountId || '',
    executiveAccountId: initial.executiveAccountId || '',
    reminderHours: String(initial.reminderHours ?? 48),
    matchTolerancePct: String(initial.matchTolerancePct ?? 2),
  });
  const set = (k) => (v) => setF((p) => ({ ...p, [k]: v }));
  const s = useStepSave(
    'roles',
    () => validateRolesStep(f),
    () => buildRolesPayload(f),
    onSaved
  );
  const picker = (label, key) => (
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
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * MCP + demo data boxes
 * ------------------------------------------------------------------------- */
const McpBox = ({ endpoint }) => (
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

const DemoBox = ({ onChanged, disabled }) => {
  const [action, setAction] = useState(null); // 'seed' | 'remove'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  // Demo people: role key -> accountId. Empty roles are filled with the current admin by the server.
  const [people, setPeople] = useState({});

  const run = async () => {
    setBusy(true);
    setError(null);
    const res = action === 'seed' ? await callService('seedDemoData', buildSeedPayload(people)) : await callService('removeDemoData', {});
    setBusy(false);
    if (res.ok) {
      setDone(action === 'seed' ? '✔ Demo data loaded.' : '✔ Demo data removed.');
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
      {action ? <ConfirmModal summary={summary} busy={busy} error={error} danger={action === 'remove'} onCancel={() => { setAction(null); setError(null); }} onConfirm={run} /> : null}
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Page
 * ------------------------------------------------------------------------- */
const STEP_DEFS = [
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
  const [me, setMe] = useState(null);
  useEffect(() => {
    callService('whoAmI', {}).then((r) => r.ok && setMe(r.data));
  }, []);

  if ((settingsRes.status === 'loading' && !settingsRes.data) || (statusRes.status === 'loading' && !statusRes.data)) {
    return <Loading label="Loading settings" />;
  }
  // FORBIDDEN here means the caller is not an admin (the page is admin-only anyway).
  if (settingsRes.status === 'error' && !settingsRes.data) return <ErrorBanner error={settingsRes.error} onRetry={settingsRes.reload} />;

  const data = settingsRes.data || {};
  const settings = data.settings || {};
  const steps = (statusRes.data && statusRes.data.steps) || {};
  const progress = setupProgress(steps);
  const currency = (settings.currency && settings.currency.code) || 'USD';
  const reloadAll = () => setVersion((v) => v + 1);
  const label = (def) => `${steps[def.key] ? '✔' : '○'} ${def.title}`;

  return (
    <Stack space="space.300">
      <Heading size="large" as="h1">
        BuyDesk administration
      </Heading>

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
          <ProjectStep initial={settings.project || {}} onSaved={reloadAll} />
        </TabPanel>
        <TabPanel>
          <CurrencyStep initial={settings.currency || {}} onSaved={reloadAll} />
        </TabPanel>
        <TabPanel>
          <CostCentersStep initial={settings.costCenters || []} currency={currency} onSaved={reloadAll} />
        </TabPanel>
        <TabPanel>
          <PolicyStep initial={settings.policy || {}} currency={currency} centers={settings.costCenters || []} onSaved={reloadAll} />
        </TabPanel>
        <TabPanel>
          <RolesStep initial={settings.roles || {}} onSaved={reloadAll} />
        </TabPanel>
      </Tabs>

      <McpBox endpoint={data.mcpEndpoint} />
      <DemoBox onChanged={reloadAll} disabled={!progress.complete} />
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
