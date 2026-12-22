/**
 * BuyDesk global page (spec 9.2) with three tabs: Overview, Requests, Approvals.
 *
 * All data comes from resolvers via `invoke()`. Charts use the UI Kit
 * StackBarChart (spec spike S6). Every chart is paired with a table of the
 * same numbers so nothing depends on colour alone.
 */
import React, { useState } from 'react';
import ForgeReconciler, {
  Button,
  DatePicker,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Select,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  StackBarChart,
  UserPicker,
} from '@forge/react';
import type { ReactNode } from 'react';
import { callService, useService } from '../shared/hooks';
import { buildActionCall } from '../shared/actions';
import {
  SOURCE_OPTIONS,
  STATE_OPTIONS,
  buildFilters,
  chartRows,
  commentRequired,
  dateOrEmpty,
  describeAction,
  formatDate,
  formatMoney,
  stateMeta,
} from '../shared/format';
import { ConfirmModal, ErrorBanner, IssueLink, Loading, Person, SourceBadge, StateLozenge } from '../shared/components';
import type { ActionId, DashboardView, MyApproval, ServiceError } from '../shared/types';

/** An entry of a Select dropdown. */
interface SelectOption {
  label: string;
  value: string;
}

/** Build a DynamicTable head from a list of column titles. */
const makeHead = (titles: string[]) => ({ cells: titles.map((t) => ({ key: t, content: t })) });
/** Build a DynamicTable row from an array of cell contents. */
const makeRow = (key: string, cells: ReactNode[]) => ({ key, cells: cells.map((content, i) => ({ key: `${key}-${i}`, content })) });

/* ---------------------------------------------------------------------------
 * Overview tab
 * ------------------------------------------------------------------------- */
/*
 * Every tab receives `version`, a number the page shell bumps after ANY
 * successful write (decision, submit, cancel, PO, receipt). Each tab passes
 * it to useService as the reload key, so all tabs refetch together and the
 * Requests tab never shows a stale state after an approval elsewhere.
 */
const OverviewTab = ({ version }: { version: number }) => {
  const { status, data, error, reload } = useService('getDashboard', {}, `dash-${version}`);
  if (status === 'loading') return <Loading label="Loading dashboard" />;
  if (status === 'error') return <ErrorBanner error={error} onRetry={reload} />;

  const d: Partial<DashboardView> = data || {};
  const currency = d.currency || 'USD';
  const centers = d.costCenters || [];
  const byState = d.byState || [];
  const waiting = d.waitingLong || [];

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="medium" as="h2">
          Budget by cost center
        </Heading>
        {centers.length === 0 ? (
          <EmptyState header="No cost centers yet" description="Ask a Jira administrator to add cost centers on the BuyDesk admin page." />
        ) : (
          <>
            <StackBarChart
              title="Spent, committed and remaining"
              subtitle={`Amounts in ${currency}`}
              data={chartRows(centers)}
              xAccessor="costCenter"
              yAccessor="amount"
              colorAccessor="series"
              height={320}
            />
            {/* The same numbers as a table: readable without colour or hover. */}
            <DynamicTable
              label="Budget by cost center"
              head={makeHead(['Cost center', 'Budget', 'Spent', 'Committed', 'Remaining', 'Status'])}
              rows={centers.map((c) =>
                makeRow(`cc-${c.code}`, [
                  c.name ? `${c.name} (${c.code})` : c.code,
                  formatMoney(c.budget, currency),
                  formatMoney(c.spent, currency),
                  formatMoney(c.committed, currency),
                  formatMoney(c.remaining, currency),
                  Number(c.remaining) < 0 ? '✖ Over budget' : '✔ Within budget',
                ])
              )}
            />
          </>
        )}
      </Stack>

      <Stack space="space.100">
        <Heading size="medium" as="h2">
          Requests by state
        </Heading>
        <DynamicTable
          label="Requests by state"
          head={makeHead(['State', 'Requests', 'Total value'])}
          rows={byState.map((s) => makeRow(`st-${s.state}`, [<StateLozenge state={s.state} />, String(s.count), formatMoney(s.total, currency)]))}
          emptyView={<EmptyState header="No requests yet" description="Create a request with the BuyDesk Rovo agent, or load demo data on the admin page." />}
        />
      </Stack>

      <Stack space="space.100">
        <Heading size="medium" as="h2">
          Waiting longer than the reminder threshold
        </Heading>
        <DynamicTable
          label="Requests waiting for approval too long"
          head={makeHead(['Request', 'Title', 'Waiting step', 'Hours waiting'])}
          rows={waiting.map((w) =>
            makeRow(`wait-${w.requestNo}`, [<IssueLink issueKey={w.issueKey}>{w.requestNo}</IssueLink>, w.title, <Person row={w} prefix="approver" />, `⏳ ${w.hoursWaiting}h`])
          )}
          emptyView={<EmptyState header="Nothing is overdue" description="Approvals are within the reminder threshold." />}
        />
      </Stack>
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Requests tab
 * ------------------------------------------------------------------------- */
const EMPTY_FILTERS = { state: '', costCenter: '', requester: '', source: '', from: '', to: '' };

const RequestsTab = ({ version }: { version: number }) => {
  const [form, setForm] = useState(EMPTY_FILTERS); // what the inputs show
  const [applied, setApplied] = useState<Record<string, string>>({}); // what was last sent to the server
  const [resetCount, setResetCount] = useState(0); // bumps on Clear to reset the UserPicker
  const { status, data, error, reload } = useService('listRequests', { filters: applied }, `req-${version}`);
  const dash = useService('getDashboard', {}, `dash-${version}`); // only for cost center options + currency

  const centers = ((dash.data && dash.data.costCenters) || []).map((c) => ({ label: c.name || c.code, value: c.code }));
  const currency = (dash.data && dash.data.currency) || (data && data.currency) || 'USD';
  const requests = (data && data.requests) || [];
  const set = (k: keyof typeof EMPTY_FILTERS) => (v: string) => setForm((p) => ({ ...p, [k]: v }));
  // Select passes the option object; clearing passes null.
  const pick = (k: keyof typeof EMPTY_FILTERS) => (opt: SelectOption | null) => set(k)(opt ? opt.value : '');
  const findOpt = (opts: SelectOption[], v: string) => opts.find((o) => o.value === v) || null;

  return (
    <Stack space="space.200">
      <Inline space="space.100" shouldWrap alignBlock="end">
        <Stack space="space.050">
          <Text weight="bold">State</Text>
          <Select isClearable options={STATE_OPTIONS} value={findOpt(STATE_OPTIONS, form.state)} onChange={pick('state')} placeholder="Any state" />
        </Stack>
        <Stack space="space.050">
          <Text weight="bold">Cost center</Text>
          <Select isClearable options={centers} value={findOpt(centers, form.costCenter)} onChange={pick('costCenter')} placeholder="Any cost center" />
        </Stack>
        <Stack space="space.050">
          <Text weight="bold">Source</Text>
          <Select isClearable options={SOURCE_OPTIONS} value={findOpt(SOURCE_OPTIONS, form.source)} onChange={pick('source')} placeholder="Any source" />
        </Stack>
        <Stack space="space.050">
          {/* The service filters by the requester's Jira accountId, so pick a person
              rather than typing a name. `key` remounts the picker on Clear, which
              is the simplest way to empty it. Clearing the picker sends null. */}
          <UserPicker
            key={`requester-${resetCount}`}
            label="Requester"
            name="requester"
            placeholder="Anyone"
            onChange={(user) => set('requester')(user && user.id ? user.id : '')}
          />
        </Stack>
        <Stack space="space.050">
          <Text weight="bold">From</Text>
          {/* Uncontrolled and empty by default: passing value='' made the picker
              show a bogus date (2/18/1993). `key` remounts it on Clear, and
              dateOrEmpty keeps only a real YYYY-MM-DD. */}
          <DatePicker key={`from-${resetCount}`} placeholder="Any date" onChange={(v) => set('from')(dateOrEmpty(v))} />
        </Stack>
        <Stack space="space.050">
          <Text weight="bold">To</Text>
          <DatePicker key={`to-${resetCount}`} placeholder="Any date" onChange={(v) => set('to')(dateOrEmpty(v))} />
        </Stack>
        <Button appearance="primary" onClick={() => setApplied(buildFilters(form))}>
          Apply filters
        </Button>
        <Button
          onClick={() => {
            setForm(EMPTY_FILTERS);
            setApplied({});
            setResetCount((n) => n + 1);
          }}
        >
          Clear
        </Button>
      </Inline>

      {status === 'error' ? <ErrorBanner error={error} onRetry={reload} /> : null}

      <DynamicTable
        label="Requests"
        isLoading={status === 'loading'}
        rowsPerPage={15}
        defaultSortKey="requestNo"
        defaultSortOrder="DESC"
        head={{
          cells: [
            { key: 'requestNo', content: 'Request', isSortable: true },
            { key: 'title', content: 'Title' },
            { key: 'state', content: 'State' },
            { key: 'costCenter', content: 'Cost center', isSortable: true },
            { key: 'requester', content: 'Requester' },
            { key: 'total', content: 'Total', isSortable: true },
            { key: 'createdAt', content: 'Created', isSortable: true },
            { key: 'source', content: 'Source' },
          ],
        }}
        rows={requests.map((r) => ({
          key: `req-${r.requestNo}`,
          cells: [
            // The row opens the Jira work item through its key.
            { key: 'requestNo', content: <IssueLink issueKey={r.issueKey}>{r.requestNo}</IssueLink>, sortValue: r.requestNo },
            { key: 'title', content: r.title },
            { key: 'state', content: <StateLozenge state={r.state} />, sortValue: stateMeta(r.state).label },
            { key: 'costCenter', content: r.costCenter || '-', sortValue: r.costCenter || '' },
            { key: 'requester', content: <Person row={r} prefix="requester" /> },
            { key: 'total', content: formatMoney(r.total, currency), sortValue: Number(r.total) },
            { key: 'createdAt', content: formatDate(r.createdAt), sortValue: r.createdAt || '' },
            { key: 'source', content: <SourceBadge source={r.source} /> },
          ],
        }))}
        emptyView={
          <EmptyState
            header="No requests match"
            description={Object.keys(applied).length ? 'Try clearing the filters.' : 'Draft a request with the BuyDesk Rovo agent to get started.'}
          />
        }
      />
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Approvals tab
 * ------------------------------------------------------------------------- */
const ApprovalsTab = ({ version, onChanged }: { version: number; onChanged: () => void }) => {
  const { status, data, error, reload } = useService('listMyApprovals', {}, `appr-${version}`);
  const [pending, setPending] = useState<{ item: MyApproval; action: ActionId } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ServiceError | null>(null);

  if (status === 'loading' && !data) return <Loading label="Loading your approvals" />;
  if (status === 'error' && !data) return <ErrorBanner error={error} onRetry={reload} />;

  const approvals = [...((data && data.approvals) || [])].sort((a, b) => String(a.since).localeCompare(String(b.since))); // oldest first
  const currency = (data && data.currency) || 'USD';

  const close = () => {
    setPending(null);
    setActionError(null);
  };

  const run = async (comment: string) => {
    setBusy(true);
    setActionError(null);
    // `!`: only the confirm dialog calls run, and it renders only while `pending` is set.
    const { method, payload } = buildActionCall(pending!.action, pending!.item.requestNo, { comment });
    const res = await callService(method, payload);
    setBusy(false);
    if (res.ok) {
      close();
      // Tell the page shell: it bumps `version`, which refetches EVERY tab.
      onChanged();
    } else {
      setActionError(res.error);
    }
  };

  let modal = null;
  if (pending) {
    const { item, action } = pending;
    modal = (
      <ConfirmModal
        summary={describeAction(action, {
          requestNo: item.requestNo,
          total: item.total,
          currency,
          budget: { overBudget: item.overBudget, amountOver: item.amountOver, after: item.remainingAfter },
        })}
        commentLabel={action === 'approve' && item.overBudget ? 'Override note' : 'Comment'}
        commentRequired={commentRequired(action, item.overBudget)}
        busy={busy}
        error={actionError}
        danger={action === 'reject'}
        onCancel={close}
        onConfirm={run}
      />
    );
  }

  return (
    <Stack space="space.200">
      {status === 'error' ? <ErrorBanner error={error} onRetry={reload} /> : null}
      <DynamicTable
        label="My open approval steps"
        isLoading={status === 'loading'}
        head={makeHead(['Waiting since', 'Request', 'Title', 'Requester', 'Total', 'Budget', 'Decision'])}
        rows={approvals.map((a) =>
          makeRow(`appr-${a.requestNo}`, [
            formatDate(a.since),
            <IssueLink issueKey={a.issueKey}>{a.requestNo}</IssueLink>,
            a.title,
            <Person row={a} prefix="requester" />,
            formatMoney(a.total, currency),
            a.overBudget ? '✖ Over budget' : '✔ Within budget',
            <Inline space="space.050">
              <Button appearance="primary" spacing="compact" onClick={() => setPending({ item: a, action: 'approve' })}>
                Approve
              </Button>
              <Button appearance="danger" spacing="compact" onClick={() => setPending({ item: a, action: 'reject' })}>
                Reject
              </Button>
            </Inline>,
          ])
        )}
        emptyView={<EmptyState header="Nothing is waiting for you" description="Approval steps assigned to you appear here, oldest first." />}
      />
      {modal}
    </Stack>
  );
};

/* ---------------------------------------------------------------------------
 * Page shell
 * ------------------------------------------------------------------------- */
const App = () => {
  // Shared data version: bumped after any successful write on this page.
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);
  // No inner "BuyDesk" heading: Jira already shows the page title above the app.
  return (
  <Stack space="space.200">
    <Inline alignInline="end">
      <Button spacing="compact" onClick={changed}>
        Refresh
      </Button>
    </Inline>
    <Tabs id="buydesk-tabs">
      <TabList>
        <Tab>Overview</Tab>
        <Tab>Requests</Tab>
        <Tab>Approvals</Tab>
      </TabList>
      <TabPanel>
        <OverviewTab version={version} />
      </TabPanel>
      <TabPanel>
        <RequestsTab version={version} />
      </TabPanel>
      <TabPanel>
        <ApprovalsTab version={version} onChanged={changed} />
      </TabPanel>
    </Tabs>
  </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
