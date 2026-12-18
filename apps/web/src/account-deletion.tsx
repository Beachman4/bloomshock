import { useState, type FormEvent } from 'react';
import { requestAccountDeletion, type AccountDeletionReceipt } from './api';
import { accountDeletionSteps, PageMessage } from './ui';

export function AccountDeletion() {
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<AccountDeletionReceipt>();
  const [missingAccount, setMissingAccount] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get('email') ?? '').trim();
    const accountId = String(fields.get('accountId') ?? '').trim();
    const handle = String(fields.get('handle') ?? '').trim();
    const reason = String(fields.get('reason') ?? '').trim();
    setError('');
    setMissingAccount(!accountId && !handle);
    if (!accountId && !handle) {
      form.querySelector<HTMLInputElement>('#deletion-account-id')?.focus();
      return;
    }

    setSubmitting(true);
    const result = await requestAccountDeletion({
      email,
      ...(accountId ? { accountId } : {}),
      ...(handle ? { handle } : {}),
      ...(reason ? { reason } : {}),
    });
    setSubmitting(false);
    if (result.kind === 'ok') {
      setReceipt(result.data);
    } else if (result.kind === 'error' && ['RATE_LIMITED', 'HTTP_429'].includes(result.error)) {
      setError('Too many requests. Wait a few minutes and try again.');
    } else if (result.kind === 'error') {
      setError('We couldn’t accept your request. Check the email address and account details, then try again.');
    } else {
      setError('We couldn’t tell if your request went through. Try again in a few minutes.');
    }
  }

  const receivedAt = receipt && new Date(receipt.receivedAtMs);
  return <PageMessage title="Delete your Bloomshock account">
    <h2>Delete immediately in the app</h2>
    <p>Open Bloomshock and go to <strong>{accountDeletionSteps}</strong>. Follow the confirmation steps to delete your account. Guest accounts can also be deleted.</p>
    <h2>What happens to your data</h2>
    <p>Deletion removes your profile, garden, progress, inventory, Bloomshock-hosted shares, and notification settings. It also ends your active sessions. Personal data is purged within 30 days.</p>
    <p>We may keep de-identified records for purchase audits, fraud prevention, and shared game history. Limited records may also be kept where required for disputes, security, or legal obligations. See the <a href="/privacy#account-deletion">Privacy Policy</a> for details.</p>
    <h2 id="deletion-form-heading">Request deletion on the web</h2>
    <div role="status">
      {receipt && receivedAt && <>
        <h3>Request received</h3>
        <p>Keep your request ID for your records. We may email you to verify the account before deleting it.</p>
        <dl className="deletion-receipt">
          <dt>Request ID</dt><dd>{receipt.requestId}</dd>
          <dt>Status</dt><dd>{receipt.status}</dd>
          <dt>Received</dt><dd><time dateTime={receivedAt.toISOString()}>{receivedAt.toLocaleString()}</time></dd>
          <dt>Retention window</dt><dd>{receipt.retentionWindowDays} {receipt.retentionWindowDays === 1 ? 'day' : 'days'}</dd>
        </dl>
      </>}
    </div>
    {!receipt && <>
      <p>Use this form if you can’t access the app. We use your email and account details to check the account is yours and handle your request.</p>
      <form className="deletion-form" aria-labelledby="deletion-form-heading" onSubmit={submit}>
        <label htmlFor="deletion-email">Contact email (required)</label>
        <input id="deletion-email" name="email" type="email" autoComplete="email" maxLength={254} required />
        <fieldset aria-describedby="deletion-account-help">
          <legend>Account details</legend>
          <p id="deletion-account-help">Enter your account ID or player handle. Your Account ID is in the app under Settings → Account and legal.</p>
          {missingAccount && <p id="deletion-account-error" className="error" role="alert">Enter an account ID or a player handle to continue.</p>}
          <label htmlFor="deletion-account-id">Account ID</label>
          <input id="deletion-account-id" name="accountId" maxLength={128} aria-invalid={missingAccount || undefined}
            aria-describedby={missingAccount ? 'deletion-account-error' : undefined} />
          <label htmlFor="deletion-handle">Player handle</label>
          <input id="deletion-handle" name="handle" maxLength={64} aria-invalid={missingAccount || undefined}
            aria-describedby={missingAccount ? 'deletion-account-error' : undefined} />
        </fieldset>
        <label htmlFor="deletion-reason">Reason (optional)</label>
        <textarea id="deletion-reason" name="reason" rows={4} maxLength={2_000} aria-describedby="deletion-reason-help" />
        <small id="deletion-reason-help">Leave out passwords and payment details.</small>
        <button className="button primary" disabled={submitting} type="submit">
          {submitting ? 'Submitting…' : 'Submit deletion request'}
        </button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </>}
  </PageMessage>;
}
