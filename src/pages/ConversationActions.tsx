import React, { useCallback, useMemo, useState } from 'react';
import { useAppStore, Filters, Message } from '../store/appStore';
import { formatWindow } from '../logic/format';
import { downloadText, deletedRowsToCsv, toCsv } from '../logic/csv';
import { MAX_BATCH_CAP, MIN_BATCH_CAP, runCounts, type RunRecord } from '../logic/runMachine';
import { estimateMinutes, presetOf, presetRange, stageOf, type DatePreset } from '../logic/flow';
import { abortRun, dryRunCoversPreview, resumeRun, startRun } from '../run/controller';
import { clearPreview, findMessages, stopFinding } from '../run/preview';
import { loadLog, saveRun } from '../run/persistence';
import { DownloadIcon, InfoIcon, PaperclipIcon } from '../components/icons';

const TIME_OPTIONS = [
  { id: 'any', label: 'Any time', window: null },
  { id: 'day', label: 'Daytime', window: { startMinutes: 8 * 60, endMinutes: 18 * 60 } },
  { id: 'night', label: 'Night', window: { startMinutes: 20 * 60, endMinutes: 6 * 60 } },
] as const;

const DATE_OPTIONS: ReadonlyArray<{ id: DatePreset; label: string }> = [
  { id: 'all', label: 'All time' },
  { id: 'last30', label: 'Last 30 days' },
  { id: 'olderYear', label: 'Older than a year' },
  { id: 'custom', label: 'Custom dates' },
];

const PAUSE_TEXT: Record<string, string> = {
  user: 'Stopped. Nothing else will be touched until you continue.',
  cap: 'Paused after a batch so you can check Messenger. Continue with the next batch when ready.',
  blocked:
    'Messenger showed a warning (too many actions or a security check). Wait a while before continuing.',
  circuit: 'Several attempts failed in a row, so the run stopped. Messenger may have changed.',
  interrupted:
    'Paused because the Messenger tab was hidden or closed, or the panel was closed. Keep the tab visible, then continue.',
};

const BADGE: Record<string, { text: string; cls: string }> = {
  verified: { text: 'Ready', cls: 'bg-pine-soft text-pine-dark' },
  deleted: { text: 'Deleted', cls: 'bg-pine-soft text-pine-dark' },
  skipped: { text: 'Skipped', cls: 'bg-line text-muted' },
  failed: { text: 'Failed', cls: 'bg-rasp-soft text-rasp' },
  inflight: { text: 'Working…', cls: 'bg-line text-ink' },
};

const SHOWN = 200;

function fmtDate(ymdStr: string): string {
  const [y, m, d] = ymdStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function fmtTs(ts: number | null): string {
  return ts === null
    ? 'unknown time'
    : new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** One plain sentence describing what "Find" looks for. */
export function scopeSentence(f: Filters): string {
  const parts = ['Messages you sent'];
  if (f.fromDate && f.toDate) parts.push(`from ${fmtDate(f.fromDate)} to ${fmtDate(f.toDate)}`);
  else if (f.fromDate) parts.push(`since ${fmtDate(f.fromDate)}`);
  else if (f.toDate) parts.push(`up to ${fmtDate(f.toDate)}`);
  if (f.keyword?.trim()) parts.push(`containing “${f.keyword.trim()}”`);
  if (f.timeWindow) {
    parts.push(`around ${formatWindow(f.timeWindow.startMinutes, f.timeWindow.endMinutes)}`);
  }
  if (f.type === 'textOnly') parts.push('without attachments');
  return `${parts.join(', ')}.`;
}

function Segmented<T extends string>({
  name,
  legend,
  options,
  value,
  onChange,
  grid = false,
}: {
  name: string;
  legend: string;
  options: ReadonlyArray<{ id: T; label: string; hint?: string }>;
  value: T;
  onChange: (v: T) => void;
  grid?: boolean;
}) {
  return (
    <fieldset>
      <legend className="field-label">{legend}</legend>
      <div className={grid ? 'segmented grid grid-cols-2 gap-0.5' : 'segmented'}>
        {options.map((o) => (
          <label key={o.id} htmlFor={`${name}-${o.id}`} title={o.hint}>
            <input
              id={`${name}-${o.id}`}
              type="radio"
              name={name}
              className="sr-only"
              checked={value === o.id}
              onChange={() => onChange(o.id)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function stepState(n: number, current: number): 'done' | 'now' | 'later' {
  if (n < current) return 'done';
  return n === current ? 'now' : 'later';
}

const STEP_DOT: Record<'done' | 'now' | 'later', string> = {
  now: 'bg-pine text-white',
  done: 'bg-pine-soft text-pine-dark',
  later: 'bg-line text-muted',
};

function Steps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol className="mb-2.5 flex items-center gap-3 text-xs" aria-label="Steps">
      {['Find', 'Check', 'Delete'].map((s, i) => {
        const state = stepState(i + 1, current);
        return (
          <li
            key={s}
            className={`flex items-center gap-1.5 ${state === 'later' ? 'text-muted' : 'text-ink'}`}
            aria-current={state === 'now' ? 'step' : undefined}
          >
            <span
              className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${STEP_DOT[state]}`}
            >
              {i + 1}
            </span>
            <span className={state === 'now' ? 'font-semibold' : ''}>{s}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Progress({ run, verb }: { run: RunRecord; verb: string }) {
  const c = runCounts(run);
  const done = c.total - c.pending - c.inflight;
  const pct = c.total ? Math.round((done / c.total) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span className="font-medium">
          {verb} {Math.min(done + 1, c.total)} of {c.total}…
        </span>
        <span className="tabular text-muted">{pct}%</span>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={c.total}
        aria-valuenow={done}
        aria-label={`${verb} messages`}
      >
        <div
          className="h-full rounded-full bg-pine transition-[width]"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-1.5 text-xs text-muted">Keep the Messenger tab visible until it finishes.</p>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function ConversationActions() {
  const {
    selectedPerson,
    setSelectedPerson,
    filters,
    setFilters,
    matchedMessages: allMatches,
    previewStats: anyStats,
    previewThreadId,
    runState,
    scan: anyScan,
    previewError: anyError,
    run,
    batchCap,
    setBatchCap,
    dryVerified,
    logCount,
  } = useAppStore();
  const [confirming, setConfirming] = useState(false);

  const runHere =
    run && selectedPerson && run.conversations.some((c) => c.threadId === selectedPerson.id)
      ? run
      : null;
  /** A run going on in a different chat: nothing can be started here until it ends. */
  const runElsewhere = run && !runHere && run.state === 'running' ? run : null;

  // Search results are only ever shown (or acted on) in the chat they were read from.
  const here = Boolean(selectedPerson) && previewThreadId === selectedPerson?.id;
  const matchedMessages = useMemo(() => (here ? allMatches : []), [here, allMatches]);
  const previewStats = here ? anyStats : null;
  const scan = here ? anyScan : null;
  const previewError = here ? anyError : null;

  const dryOk = here && dryRunCoversPreview();
  const verifiedCount = dryOk ? (dryVerified?.keys.length ?? 0) : 0;
  const stage = stageOf({
    runState: runState === 'previewing' && !here ? 'idle' : runState,
    hasPreview: previewStats !== null,
    matchCount: matchedMessages.length,
    run: runHere,
    dryOk,
    verifiedCount,
  });
  const busy = stage === 'finding' || stage === 'checking' || stage === 'deleting';
  // A paused run has a fixed list, so the search can't change underneath it.
  const locked = busy || stage === 'paused' || runElsewhere !== null;
  const counts = runHere ? runCounts(runHere) : null;
  let step: 1 | 2 | 3 = 1;
  if (stage === 'found' || stage === 'checking') step = 2;
  if (stage === 'checked' || stage === 'deleting' || stage === 'done') step = 3;
  if (stage === 'paused') step = runHere?.mode === 'dry' ? 2 : 3;

  // Any change makes the old results wrong, so they are cleared rather than left stale.
  const onChangeFilters = useCallback(
    (patch: Partial<Filters>) => {
      setFilters({ ...filters, ...patch });
      setConfirming(false);
      clearPreview();
    },
    [filters, setFilters],
  );

  const datePreset = presetOf(filters, Date.now());
  const [customDates, setCustomDates] = useState(datePreset === 'custom');
  const shownPreset: DatePreset = customDates ? 'custom' : datePreset;

  const dateError =
    filters.fromDate && filters.toDate && filters.fromDate > filters.toDate
      ? 'The start date is after the end date.'
      : null;

  const timeId =
    TIME_OPTIONS.find(
      (o) =>
        (o.window === null && !filters.timeWindow) ||
        (o.window !== null &&
          filters.timeWindow?.startMinutes === o.window.startMinutes &&
          filters.timeWindow?.endMinutes === o.window.endMinutes),
    )?.id ?? 'any';

  const targetStates = useMemo(() => {
    const map = new Map<string, string>();
    runHere?.conversations.forEach((c) =>
      c.targets.forEach((t) => {
        if (t.state !== 'pending') map.set(t.key, t.state);
      }),
    );
    return map;
  }, [runHere]);

  const onExport = useCallback(() => {
    const csv = toCsv(
      ['message_key', 'sent_at', 'has_attachment', 'text'],
      matchedMessages.map((m: Message) => [
        m.id,
        m.timestamp === null ? '' : new Date(m.timestamp).toISOString(),
        m.hasAttachment ? 'yes' : 'no',
        m.text ?? '',
      ]),
    );
    const safeName = (selectedPerson?.name || 'chat').replace(/[^\w.-]+/g, '_');
    downloadText(`messages_${safeName}.csv`, csv);
  }, [matchedMessages, selectedPerson]);

  const onDownloadLog = useCallback(async () => {
    const rows = await loadLog();
    downloadText(
      `deleted_messages_${new Date().toISOString().slice(0, 10)}.csv`,
      deletedRowsToCsv(rows),
    );
  }, []);

  const onCancelRun = useCallback(async () => {
    useAppStore.setState({ run: null, runState: 'idle' });
    await saveRun(null);
  }, []);

  const name = selectedPerson?.name ?? 'the other person';
  const problem =
    runHere?.conversations[0]?.error ??
    runHere?.conversations[0]?.targets.find((t) => t.state === 'failed' || t.state === 'skipped')
      ?.reason;
  const notDeleted = counts ? counts.total - counts.deleted : 0;
  const quietButton =
    'rounded-lg border border-line bg-white px-3 py-2.5 text-sm font-medium hover:bg-paper';
  const dangerButton =
    'rounded-lg bg-rasp px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90';

  // ── action bar (bottom): one primary action that says what happens next ──
  let action: React.ReactNode;
  switch (stage) {
    case 'finding':
      action = (
        <>
          <div className="flex gap-2">
            <button type="button" className="btn-primary flex-1" disabled>
              Reading this chat…
            </button>
            <button type="button" className={quietButton} onClick={stopFinding}>
              Stop
            </button>
          </div>
          <p className="mt-1.5 text-xs text-muted">
            Scrolling back through the chat. Keep the Messenger tab visible.
          </p>
        </>
      );
      break;
    case 'found':
      action = (
        <>
          <button type="button" className="btn-primary w-full" onClick={() => startRun('dry')}>
            Check {plural(matchedMessages.length, 'message', 'messages')}
          </button>
          <p className="mt-1.5 text-xs text-muted">
            Opens each message’s menu to confirm you can unsend it, then backs out. Nothing is
            deleted. About {estimateMinutes(matchedMessages.length, 'dry')} min.
          </p>
        </>
      );
      break;
    case 'checking':
    case 'deleting':
      action = (
        <div className="flex items-end gap-3">
          <div className="min-w-0 flex-1">
            {runHere ? (
              <Progress run={runHere} verb={stage === 'checking' ? 'Checking' : 'Deleting'} />
            ) : null}
          </div>
          <button type="button" className={quietButton} onClick={abortRun}>
            Stop
          </button>
        </div>
      );
      break;
    case 'checked':
      action = confirming ? (
        <div role="alertdialog" aria-labelledby="confirm-title" aria-describedby="confirm-desc">
          <p id="confirm-title" className="text-sm font-semibold">
            Unsend {plural(verifiedCount, 'message', 'messages')} for everyone?
          </p>
          <p id="confirm-desc" className="mt-0.5 text-xs text-muted">
            They’ll disappear for {name} too, and Messenger shows “You unsent a message” instead.
            This can’t be undone.
          </p>
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              className={`${quietButton} flex-1`}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`${dangerButton} flex-1`}
              onClick={() => {
                setConfirming(false);
                startRun('live');
              }}
            >
              Yes, unsend
            </button>
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`${dangerButton} w-full`}
            onClick={() => setConfirming(true)}
          >
            Delete {plural(verifiedCount, 'message', 'messages')}
          </button>
          <p className="mt-1.5 text-xs text-muted">
            {verifiedCount === matchedMessages.length
              ? 'All matches were confirmed as yours.'
              : `${verifiedCount} of ${matchedMessages.length} were confirmed as yours; only those will be deleted.`}{' '}
            Pauses after every {batchCap}. About {estimateMinutes(verifiedCount, 'live')} min.
          </p>
        </>
      );
      break;
    case 'nothing-verified':
      action = (
        <>
          <p className="mb-2 text-sm">
            None of these could be confirmed, so there’s nothing safe to delete.
            {problem ? <span className="block text-xs text-muted">{problem}</span> : null}
          </p>
          <button type="button" className="btn-primary w-full" onClick={clearPreview}>
            Search again
          </button>
        </>
      );
      break;
    case 'paused':
      action = (
        <>
          <p className="mb-2 text-sm">
            {PAUSE_TEXT[runHere?.pauseReason ?? 'user']}{' '}
            {counts ? (
              <span className="text-muted">
                {runHere?.mode === 'live'
                  ? `${counts.deleted} deleted, ${counts.pending + counts.inflight} left.`
                  : `${counts.verified} checked, ${counts.pending + counts.inflight} left.`}
              </span>
            ) : null}
          </p>
          <div className="flex gap-2">
            <button type="button" className={quietButton} onClick={onCancelRun}>
              Cancel run
            </button>
            <button type="button" className="btn-primary flex-1" onClick={resumeRun}>
              {runHere?.pauseReason === 'cap' ? 'Continue with next batch' : 'Continue'}
            </button>
          </div>
        </>
      );
      break;
    case 'done':
      action = (
        <>
          <p className="mb-2 text-sm">
            <span className="font-semibold">
              Deleted {plural(counts?.deleted ?? 0, 'message', 'messages')}.
            </span>{' '}
            {notDeleted > 0 ? (
              <span className="text-muted">
                {plural(notDeleted, 'message was', 'messages were')} left as before.
                {problem ? <span className="block text-xs">{problem}</span> : null}
              </span>
            ) : null}
          </p>
          <div className="flex gap-2">
            <button type="button" className={quietButton} onClick={onDownloadLog}>
              Download log
            </button>
            <button
              type="button"
              className="btn-primary flex-1"
              onClick={() => {
                onCancelRun();
                clearPreview();
              }}
            >
              Find more messages
            </button>
          </div>
        </>
      );
      break;
    default:
      action = (
        <button
          type="button"
          className="btn-primary w-full"
          onClick={findMessages}
          disabled={Boolean(dateError)}
        >
          Find my messages
        </button>
      );
  }

  if (runElsewhere) {
    const other = runElsewhere.conversations[0];
    action = (
      <>
        <p className="mb-2 text-sm">
          Busy with {other.name}. Wait for it to finish, or open that chat to stop it.
        </p>
        <button
          type="button"
          className="btn-primary w-full"
          onClick={() =>
            setSelectedPerson({
              id: other.threadId,
              threadId: other.threadId,
              name: other.name,
              href: other.href,
            })
          }
        >
          Open {other.name}
        </button>
      </>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <form
          className="px-4 py-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (stage === 'idle' || stage === 'empty') findMessages();
          }}
        >
          <fieldset disabled={locked} className="space-y-4">
            <legend className="sr-only">Which messages to find</legend>
            <Segmented
              name="dates"
              legend="When"
              grid
              value={shownPreset}
              options={DATE_OPTIONS}
              onChange={(p) => {
                setCustomDates(p === 'custom');
                if (p !== 'custom') onChangeFilters(presetRange(p, Date.now()));
              }}
            />
            {shownPreset === 'custom' ? (
              <div>
                <div className="grid grid-cols-2 gap-2">
                  <label htmlFor="from-date" className="text-xs text-muted">
                    From
                    <input
                      id="from-date"
                      type="date"
                      className="field mt-1"
                      value={filters.fromDate || ''}
                      max={filters.toDate || undefined}
                      onChange={(e) => onChangeFilters({ fromDate: e.target.value })}
                    />
                  </label>
                  <label htmlFor="to-date" className="text-xs text-muted">
                    To
                    <input
                      id="to-date"
                      type="date"
                      className="field mt-1"
                      value={filters.toDate || ''}
                      min={filters.fromDate || undefined}
                      onChange={(e) => onChangeFilters({ toDate: e.target.value })}
                    />
                  </label>
                </div>
                {dateError ? (
                  <p className="mt-1.5 text-xs text-rasp" role="alert">
                    {dateError}
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-muted">Leave a date empty for no limit.</p>
                )}
              </div>
            ) : null}

            <label htmlFor="keyword" className="field-label">
              Contains text <span className="font-normal text-muted">(optional)</span>
              <input
                id="keyword"
                className="field mt-1.5 font-normal"
                placeholder="Any text"
                value={filters.keyword || ''}
                onChange={(e) => onChangeFilters({ keyword: e.target.value })}
              />
            </label>

            <details>
              <summary className="cursor-pointer select-none text-[13px] font-medium text-pine">
                More options
              </summary>
              <div className="mt-3 space-y-4">
                <Segmented
                  name="time"
                  legend="Time of day"
                  value={timeId}
                  options={TIME_OPTIONS.map((o) => ({
                    id: o.id,
                    label: o.label,
                    hint: o.window
                      ? formatWindow(o.window.startMinutes, o.window.endMinutes)
                      : undefined,
                  }))}
                  onChange={(id) =>
                    onChangeFilters({
                      timeWindow: TIME_OPTIONS.find((o) => o.id === id)?.window ?? null,
                    })
                  }
                />
                <Segmented
                  name="type"
                  legend="Messages"
                  value={filters.type === 'textOnly' ? 'textOnly' : 'includeAttachments'}
                  options={[
                    { id: 'includeAttachments', label: 'Text and photos' },
                    { id: 'textOnly', label: 'Text only' },
                  ]}
                  onChange={(type) => onChangeFilters({ type })}
                />
                <label htmlFor="batch-size" className="field-label">
                  Pause after every
                  <span className="mt-1.5 flex items-center gap-2 font-normal">
                    <input
                      id="batch-size"
                      type="number"
                      min={MIN_BATCH_CAP}
                      max={MAX_BATCH_CAP}
                      className="field w-20"
                      value={batchCap}
                      onChange={(e) => setBatchCap(Number(e.target.value))}
                    />
                    <span className="text-sm text-muted">deletions</span>
                  </span>
                </label>
              </div>
            </details>
          </fieldset>
        </form>

        {previewError ? (
          <p className="mx-4 mb-4 rounded-lg bg-rasp-soft px-3 py-2 text-sm text-rasp" role="alert">
            {previewError}
          </p>
        ) : null}

        {previewStats ? (
          <section className="border-t border-line px-4 py-4" aria-live="polite">
            <p className="flex items-baseline gap-2">
              <span className="tabular text-4xl font-semibold leading-none text-rasp">
                {previewStats.count}
              </span>
              <span className="text-sm">
                {previewStats.count === 1 ? 'message matches' : 'messages match'}
              </span>
            </p>
            <p className="mt-1 text-xs text-muted">{scopeSentence(filters)}</p>
            {scan ? (
              <p className="mt-2 flex gap-1.5 text-xs text-muted">
                <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                <span>
                  Read {plural(scan.scanned, 'message', 'messages')}
                  {scan.oldestTs ? ` back to ${fmtTs(scan.oldestTs)}` : ''}.
                  {scan.complete
                    ? ''
                    : ' Older ones weren’t reached; pick a narrower date range to go further.'}
                  {scan.unknown
                    ? ` ${scan.unknown} couldn’t be confirmed as yours and are left out.`
                    : ''}
                  {scan.alreadyDeleted
                    ? ` ${scan.alreadyDeleted} deleted earlier are left out.`
                    : ''}
                </span>
              </p>
            ) : null}

            {previewStats.count === 0 ? (
              <p className="mt-3 text-sm text-muted">
                Nothing matches. Try “All time” or a shorter search text.
              </p>
            ) : (
              <>
                <ul className="mt-3 divide-y divide-line">
                  {matchedMessages.slice(0, SHOWN).map((m) => {
                    const badge = BADGE[targetStates.get(m.id) ?? ''];
                    return (
                      <li key={m.id} className="flex items-start gap-2 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-1.5 text-sm">
                            <span className="truncate">{m.text || 'Photo or file'}</span>
                            {m.hasAttachment ? (
                              <>
                                <PaperclipIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                                <span className="sr-only">Has an attachment</span>
                              </>
                            ) : null}
                          </p>
                          <p className="text-xs text-muted">{fmtTs(m.timestamp)}</p>
                        </div>
                        {badge ? (
                          <span
                            className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
                          >
                            {badge.text}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {matchedMessages.length > SHOWN ? (
                  <p className="mt-1 text-xs text-muted">
                    Showing {SHOWN} of {matchedMessages.length}. All of them are included.
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-x-2">
                  <button type="button" className="btn-quiet -ml-2" onClick={onExport}>
                    <DownloadIcon /> Export list
                  </button>
                  {logCount > 0 ? (
                    <button type="button" className="btn-quiet" onClick={onDownloadLog}>
                      <DownloadIcon /> Deletion log ({logCount})
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </section>
        ) : null}
      </div>

      <div className="border-t border-line bg-paper px-4 py-3">
        <Steps current={step} />
        {action}
      </div>
    </div>
  );
}
