/**
 * Small UI Kit components shared by the panel, the global page and the admin
 * page. Only components exported by '@forge/react' are used (no <div>/<span>).
 */
import React, { useState } from 'react';
import {
  Box,
  Button,
  Inline,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  User,
} from '@forge/react';
import type { TextfieldProps } from '@forge/react';
import type { ReactNode } from 'react';
import { describeError, errorReasons, formatMoney, personOf, sourceMeta, stateMeta } from './format';
import type { ActionSummary, EventSource, RequestStatus, ServiceError } from './types';

/** Request state as a Lozenge. The glyph keeps it readable without colour. */
export const StateLozenge = ({ state }: { state: RequestStatus }) => {
  const meta = stateMeta(state);
  return (
    <Lozenge appearance={meta.appearance} isBold>
      {meta.text}
    </Lozenge>
  );
};

/** Who caused an event: Person (panel), Rovo, MCP or System. */
export const SourceBadge = ({ source }: { source: EventSource }) => {
  const meta = sourceMeta(source);
  return <Lozenge appearance={meta.appearance}>{meta.label}</Lozenge>;
};

/**
 * Show a person from a service row (see personOf in format.ts).
 * Prefers the name the server resolved; if only an accountId came back, the UI
 * Kit <User> component looks the name up (respecting the person's privacy
 * settings); with nothing at all it shows the fallback text.
 */
export const Person = ({ row, prefix, fallback = '-' }: { row: object | null; prefix: string; fallback?: string }) => {
  const { name, accountId } = personOf(row, prefix);
  if (name) return <Text>{name}</Text>;
  if (accountId) return <User accountId={accountId} />;
  return <Text>{fallback}</Text>;
};

/** A money amount formatted in the install currency. */
export const Money = ({ amount, currency }: { amount: number | string | null | undefined; currency?: string }) => <Text>{formatMoney(amount, currency)}</Text>;

/** Placeholder shown while a resolver call is in flight. */
export const Loading = ({ label = 'Loading BuyDesk data' }: { label?: string }) => (
  <Stack space="space.100" alignInline="center">
    <Spinner size="medium" label={label} />
    <Text color="color.text.subtle">{label}…</Text>
  </Stack>
);

/**
 * Error banner with the machine error code and a retry button (spec 9.4).
 * NOT_CONFIGURED gets a dedicated message pointing at the admin page.
 */
export const ErrorBanner = ({ error, onRetry }: { error: ServiceError | null; onRetry?: () => void }) => {
  const e = describeError(error);
  if (e.code === 'NOT_CONFIGURED') {
    return (
      <SectionMessage appearance="warning" title="⚠ BuyDesk setup is not finished">
        <Text>
          An administrator must complete the five setup steps in Jira settings → Apps → BuyDesk before requests can be
          used. ({e.code})
        </Text>
      </SectionMessage>
    );
  }
  // A refused submit lists each policy reason in details.violations: show them one per line.
  const reasons = errorReasons(error);
  return (
    <SectionMessage appearance="error" title={e.code === 'VALIDATION' ? '✖ This cannot be done yet' : '✖ Something went wrong'}>
      <Stack space="space.100">
        <Text>{e.text}</Text>
        {reasons.map((r) => (
          <Text key={r}>⛔ {r}</Text>
        ))}
        {onRetry ? <Button onClick={onRetry}>Retry</Button> : null}
      </Stack>
    </SectionMessage>
  );
};

/** Small helper: a label above a value, used in header grids. */
export const Field = ({ label, children }: { label: string; children?: ReactNode }) => (
  <Stack space="space.025">
    <Text size="small" color="color.text.subtle">
      {label}
    </Text>
    {children}
  </Stack>
);

/** A titled block with a thin border, used for panel sections. */
export const Section = ({ title, children }: { title: string; children?: ReactNode }) => (
  <Box padding="space.100" backgroundColor="color.background.neutral.subtle">
    <Stack space="space.100">
      <Text weight="bold">{title}</Text>
      {children}
    </Stack>
  </Box>
);

/** Link to a Jira work item. */
export const IssueLink = ({ issueKey, children }: { issueKey?: string | null; children?: string }) =>
  issueKey ? <Link href={`/browse/${issueKey}`}>{children || issueKey}</Link> : <Text>{children || '-'}</Text>;

/** The event UI Kit's Textfield and TextArea send on every keystroke. */
type InputEvent = Parameters<NonNullable<TextfieldProps['onChange']>>[0];

/** Props of TextInput; `onChange` receives the text, not the event. */
export interface TextInputProps {
  label?: string;
  defaultValue?: string | number | null;
  onChange: (value: string) => void;
  error?: string | null;
  help?: string;
  placeholder?: string;
  isRequired?: boolean;
  multiline?: boolean;
  name?: string;
}

/**
 * A labelled text input that is UNCONTROLLED: the UI Kit Textfield/TextArea
 * gets `defaultValue` once and keeps its own text, and every keystroke is
 * reported through onChange(value).
 *
 * Why: UI Kit renders in a separate frame from our code. A controlled input
 * (`value={state}`) sends each keystroke to our code and the new value back
 * again; when the person types faster than that round trip, older values
 * overwrite newer ones and keystrokes are lost or doubled ('PROC' became 'C',
 * 'Task' became 'Taskk' in a live test). Never pass the typed value back in.
 *
 * `defaultValue` is captured on the first render only, so a parent that keeps
 * the typed text in its own state can re-render freely. To reset the input
 * (e.g. a Clear button) give it a new React `key`.
 *
 * Props: label, defaultValue, onChange(value), error, help, placeholder,
 * isRequired, multiline (TextArea instead of Textfield), name.
 */
export const TextInput = ({ label, defaultValue, onChange, error, help, placeholder, isRequired, multiline, name }: TextInputProps) => {
  // useState with an initial value only: later prop changes are ignored on purpose.
  const [initial] = useState(defaultValue === undefined || defaultValue === null ? '' : String(defaultValue));
  const report = (e: InputEvent) => onChange(e && e.target ? e.target.value : '');
  return (
    <Stack space="space.050">
      {label ? (
        <Text weight="bold">
          {label}
          {isRequired ? ' *' : ''}
        </Text>
      ) : null}
      {multiline ? (
        <TextArea name={name} defaultValue={initial} placeholder={placeholder} isInvalid={Boolean(error)} onChange={report} />
      ) : (
        <Textfield name={name} defaultValue={initial} placeholder={placeholder} isInvalid={Boolean(error)} onChange={report} />
      )}
      {help ? (
        <Text size="small" color="color.text.subtle">
          {help}
        </Text>
      ) : null}
      {error ? <Text color="color.text.danger">✖ {error}</Text> : null}
    </Stack>
  );
};

/** Warning banner shown on the panel and the admin page while demo mode is on. */
export const DemoModeBanner = () => (
  <SectionMessage appearance="warning" title="⚠ Demo mode is on">
    <Text>
      One person may play every role (requester, approver, Finance, Procurement), so segregation-of-duties checks are off.
      Every decision that relies on this is marked demo_mode in the audit trail. For testing and demos only: a Jira admin
      can turn it off in BuyDesk settings, Roles step.
    </Text>
  </SectionMessage>
);

/** Props of ConfirmModal; each one is explained below. */
export interface ConfirmModalProps {
  summary: ActionSummary;
  commentLabel?: string | null;
  commentRequired?: boolean;
  busy: boolean;
  error: ServiceError | null;
  onConfirm: (comment: string) => void;
  onCancel: () => void;
  danger?: boolean;
  checks?: { blockers: string[]; warnings: string[] } | null;
  children?: ReactNode;
}

/**
 * Confirmation dialog used for Submit, Approve, Reject, etc. It restates the
 * request number, total and effect BEFORE the call is sent (spec 9.1), and
 * enforces a required comment where the rules need one.
 *
 * Props:
 *  - summary: {title, lines[], confirmLabel} from describeAction()
 *  - commentLabel: when set, a comment box is shown
 *  - commentRequired: boolean, disables confirm until a comment is typed
 *  - checks: optional {blockers[], warnings[]} shown BEFORE confirming; while
 *    there are blockers the confirm button stays disabled (e.g. Submit with an
 *    unmet policy rule)
 *  - children: optional extra controls (e.g. a quote picker)
 *  - busy / error: owned by the parent so it can run the call; an error is
 *    shown inside the dialog, which stays open
 *  - onConfirm(comment) and onCancel()
 */
export const ConfirmModal = ({ summary, commentLabel, commentRequired, busy, error, onConfirm, onCancel, danger, checks, children }: ConfirmModalProps) => {
  // The comment box is uncontrolled (see TextInput); we only read what is typed.
  const [comment, setComment] = useState('');
  const missing = commentRequired && comment.trim() === '';
  const blockers = (checks && checks.blockers) || [];
  const warnings = (checks && checks.warnings) || [];
  const blocked = blockers.length > 0;
  return (
    <ModalTransition>
      <Modal onClose={busy ? undefined : onCancel} width="medium">
        <ModalHeader>
          <ModalTitle>{summary.title}</ModalTitle>
        </ModalHeader>
        <ModalBody>
          <Stack space="space.150">
            {summary.lines.map((line) => (
              <Text key={line}>{line}</Text>
            ))}
            {blocked ? (
              <SectionMessage appearance="error" title="⛔ Fix these before you can continue">
                <Stack space="space.050">
                  {blockers.map((b) => (
                    <Text key={b}>⛔ {b}</Text>
                  ))}
                </Stack>
              </SectionMessage>
            ) : null}
            {warnings.length ? (
              <SectionMessage appearance="warning" title="⚠ Please check">
                <Stack space="space.050">
                  {warnings.map((w) => (
                    <Text key={w}>⚠ {w}</Text>
                  ))}
                </Stack>
              </SectionMessage>
            ) : null}
            {children}
            {commentLabel ? (
              <Stack space="space.050">
                <Text weight="bold">
                  {commentLabel}
                  {commentRequired ? ' (required)' : ' (optional)'}
                </Text>
                <TextArea
                  name="decision-comment"
                  defaultValue=""
                  isInvalid={missing}
                  onChange={(e) => setComment(e && e.target ? e.target.value : '')}
                />
                {missing ? <Text color="color.text.danger">✖ A comment is required for this action.</Text> : null}
              </Stack>
            ) : null}
            {error ? <ErrorBanner error={error} /> : null}
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Inline space="space.100">
            <Button appearance="subtle" onClick={onCancel} isDisabled={busy}>
              Go back
            </Button>
            <Button
              appearance={danger ? 'danger' : 'primary'}
              isDisabled={busy || missing || blocked}
              onClick={() => onConfirm(comment.trim())}
            >
              {busy ? 'Working…' : summary.confirmLabel}
            </Button>
          </Inline>
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
};
