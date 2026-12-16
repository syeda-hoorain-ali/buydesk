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
  User,
} from '@forge/react';
import { describeError, formatMoney, personOf, sourceMeta, stateMeta } from './format.js';

/** Request state as a Lozenge. The glyph keeps it readable without colour. */
export const StateLozenge = ({ state }) => {
  const meta = stateMeta(state);
  return (
    <Lozenge appearance={meta.appearance} isBold>
      {meta.text}
    </Lozenge>
  );
};

/** Who caused an event: Person (panel), Rovo, MCP or System. */
export const SourceBadge = ({ source }) => {
  const meta = sourceMeta(source);
  return <Lozenge appearance={meta.appearance}>{meta.label}</Lozenge>;
};

/** A money amount formatted in the install currency. */
/**
 * Show a person from a service row (see personOf in format.js).
 * Prefers the name the server resolved; if only an accountId came back, the UI
 * Kit <User> component looks the name up (respecting the person's privacy
 * settings); with nothing at all it shows the fallback text.
 */
export const Person = ({ row, prefix, fallback = '-' }) => {
  const { name, accountId } = personOf(row, prefix);
  if (name) return <Text>{name}</Text>;
  if (accountId) return <User accountId={accountId} />;
  return <Text>{fallback}</Text>;
};

export const Money = ({ amount, currency }) => <Text>{formatMoney(amount, currency)}</Text>;

/** Placeholder shown while a resolver call is in flight. */
export const Loading = ({ label = 'Loading BuyDesk data' }) => (
  <Stack space="space.100" alignInline="center">
    <Spinner size="medium" label={label} />
    <Text color="color.text.subtle">{label}…</Text>
  </Stack>
);

/**
 * Error banner with the machine error code and a retry button (spec 9.4).
 * NOT_CONFIGURED gets a dedicated message pointing at the admin page.
 */
export const ErrorBanner = ({ error, onRetry }) => {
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
  return (
    <SectionMessage appearance="error" title="✖ Something went wrong">
      <Stack space="space.100">
        <Text>{e.text}</Text>
        {onRetry ? <Button onClick={onRetry}>Retry</Button> : null}
      </Stack>
    </SectionMessage>
  );
};

/** Small helper: a label above a value, used in header grids. */
export const Field = ({ label, children }) => (
  <Stack space="space.025">
    <Text size="small" color="color.text.subtle">
      {label}
    </Text>
    {children}
  </Stack>
);

/** A titled block with a thin border, used for panel sections. */
export const Section = ({ title, children }) => (
  <Box padding="space.100" backgroundColor="color.background.neutral.subtle">
    <Stack space="space.100">
      <Text weight="bold">{title}</Text>
      {children}
    </Stack>
  </Box>
);

/** Link to a Jira work item. */
export const IssueLink = ({ issueKey, children }) =>
  issueKey ? <Link href={`/browse/${issueKey}`}>{children || issueKey}</Link> : <Text>{children || '-'}</Text>;

/**
 * Confirmation dialog used for Submit, Approve, Reject, etc. It restates the
 * request number, total and effect BEFORE the call is sent (spec 9.1), and
 * enforces a required comment where the rules need one.
 *
 * Props:
 *  - summary: {title, lines[], confirmLabel} from describeAction()
 *  - commentLabel: when set, a comment box is shown
 *  - commentRequired: boolean, disables confirm until a comment is typed
 *  - children: optional extra controls (e.g. a quote picker)
 *  - busy / error: owned by the parent so it can run the call
 *  - onConfirm(comment) and onCancel()
 */
export const ConfirmModal = ({ summary, commentLabel, commentRequired, busy, error, onConfirm, onCancel, danger, children }) => {
  const [comment, setComment] = useState('');
  const missing = commentRequired && comment.trim() === '';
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
            {children}
            {commentLabel ? (
              <Stack space="space.050">
                <Text weight="bold">
                  {commentLabel}
                  {commentRequired ? ' (required)' : ' (optional)'}
                </Text>
                <TextArea
                  name="decision-comment"
                  value={comment}
                  isInvalid={missing}
                  onChange={(e) => setComment(e.target.value)}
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
              isDisabled={busy || missing}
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
