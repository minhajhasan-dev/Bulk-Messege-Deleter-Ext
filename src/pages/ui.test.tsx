/* The whole flow through the real UI, controller, engine and storage. Only the Messenger tab
 * is faked (sendToTab + the active-tab lookup), so these tests run without a browser. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type {
  AdapterResult,
  ContentRequest,
  ConversationRecord,
  MessageRecord,
} from '../extension/shared/protocol';
import { useAppStore } from '../store/appStore';

const fake = vi.hoisted(() => ({
  calls: [] as string[],
  tab: { ok: true as boolean, detail: '' },
  hangDeletes: false,
  release: null as null | (() => void),
}));

const AVATAR = 'https://scontent.xx.fbcdn.net/v/alice.jpg';
const day = (d: number, h: number) => new Date(2026, 10, d, h, 0).getTime();

function conversations(n: number): ConversationRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    threadId: `t${i}`,
    href: `https://www.facebook.com/messages/t/t${i}/`,
    name: i === 0 ? 'Alice Johnson' : `Person ${i}`,
    lastActivityTs: Date.now() - 60_000 * (i + 1),
    lastActivityLabel: '1m',
    hasAttachment: false,
    unread: i === 0,
    avatarUrl: i === 0 ? AVATAR : null,
  }));
}

const msg = (key: string, text: string, ts: number, author: MessageRecord['author'] = 'me') =>
  ({
    key,
    threadId: 't0',
    author,
    text,
    hasAttachment: false,
    unsent: false,
    timestamp: ts,
    timestampLabel: 'x',
    position: 0,
  }) satisfies MessageRecord;

const MESSAGES = [
  msg('k1', 'hello world', day(2, 10)),
  msg('k2', 'hello back', day(2, 11), 'them'),
  msg('k3', 'hello again', day(3, 21)),
  msg('k4', 'unclear one', day(3, 22), 'unknown'),
];

async function reply(req: ContentRequest): Promise<AdapterResult<unknown>> {
  fake.calls.push(req.type === 'deleteMessage' ? `${req.mode}:${req.target.key}` : req.type);
  const ok = (data: unknown) => ({ ok: true as const, data, misses: [] });
  switch (req.type) {
    case 'getPeople':
      return ok(conversations(3));
    case 'getAccount':
      return ok({ name: 'Minhaj', avatarUrl: 'https://scontent.xx.fbcdn.net/v/me.jpg' });
    case 'openConversation':
      return ok({ threadId: req.threadId });
    case 'getMessages':
      return ok({
        threadId: req.threadId,
        messages: MESSAGES,
        complete: true,
        oldestTs: day(2, 10),
      });
    case 'deleteMessage':
      if (fake.hangDeletes) {
        await new Promise<void>((r) => {
          fake.release = r;
        });
        return { ok: false, error: 'aborted', detail: 'Aborted.', misses: [] };
      }
      return ok({
        key: req.target.key,
        mode: req.mode,
        result: req.mode === 'dry' ? 'verified' : 'deleted',
        before: 1,
        after: 0,
      });
    default:
      return ok({ aborted: true });
  }
}

vi.mock('../extension/shared/extensionApi', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../extension/shared/extensionApi')>();
  return { ...orig, sendToTab: (_tab: number, req: ContentRequest) => reply(req) };
});
vi.mock('../run/steps', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../run/steps')>();
  return {
    ...orig,
    messengerTab: async () =>
      fake.tab.ok ? { ok: true, tabId: 1 } : { ok: false, detail: fake.tab.detail },
  };
});
vi.mock('../logic/pacing', () => ({ pace: async () => true }));

const { default: App } = await import('../App');
const { loadLog, saveRun } = await import('../run/persistence');
const { startRun } = await import('../run/controller');
const { stopFinding } = await import('../run/preview');
const { createRun } = await import('../logic/runMachine');

beforeEach(() => {
  localStorage.clear();
  fake.calls.length = 0;
  fake.tab = { ok: true, detail: '' };
  fake.hangDeletes = false;
  useAppStore.setState({
    people: [],
    peopleError: null,
    selectedPerson: null,
    account: null,
    debug: false,
    filters: { type: 'includeAttachments', timeWindow: null },
    matchedMessages: [],
    previewStats: null,
    scan: null,
    previewThreadId: null,
    previewError: null,
    runState: 'idle',
    run: null,
    dryVerified: null,
    batchCap: 25,
    logCount: 0,
  });
});

async function openAlice() {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /Alice Johnson/ }));
  return screen.findByRole('button', { name: 'Find my messages' });
}

describe('chat list', () => {
  it('shows profile pictures, your account, and unread state', async () => {
    const { container } = render(<App />);
    expect(await screen.findByText('Alice Johnson')).toBeInTheDocument();
    expect(container.querySelector(`img[src="${AVATAR}"]`)).not.toBeNull();
    // People without a picture get initials instead.
    expect(screen.getByText('P1')).toBeInTheDocument();
    expect(await screen.findByText(/Signed in as Minhaj/)).toBeInTheDocument();
    expect(screen.getByText('Unread')).toBeInTheDocument();
  });

  it('falls back to initials when a picture fails to load', async () => {
    const { container } = render(<App />);
    await screen.findByText('Alice Johnson');
    const img = container.querySelector(`img[src="${AVATAR}"]`) as HTMLImageElement;
    fireEvent.error(img);
    expect(container.querySelector(`img[src="${AVATAR}"]`)).toBeNull();
    expect(screen.getByText('AJ')).toBeInTheDocument();
  });

  it('explains what to do on a page that is not Messenger', async () => {
    fake.tab = { ok: false, detail: 'Open facebook.com/messages or messenger.com in this tab.' };
    render(<App />);
    expect(await screen.findByText('Can’t load your chats')).toBeInTheDocument();
    expect(screen.getByText(/Open facebook.com\/messages/)).toBeInTheDocument();
  });

  it('has a troubleshooting panel with debug mode', async () => {
    render(<App />);
    await screen.findByText('Alice Johnson');
    fireEvent.click(screen.getByRole('button', { name: 'Having trouble?' }));
    fireEvent.click(screen.getByLabelText(/Debug mode/));
    expect(useAppStore.getState().debug).toBe(true);
  });
});

describe('find → check → delete', () => {
  it('runs the whole flow and only ever deletes verified messages of yours', async () => {
    const find = await openAlice();
    fireEvent.change(screen.getByLabelText(/Contains text/), { target: { value: 'hello' } });
    fireEvent.click(find);

    // Found: only your own matching messages; the unclear one is reported, not listed.
    expect(await screen.findByText('messages match')).toBeInTheDocument();
    expect(screen.getByText('hello world')).toBeInTheDocument();
    expect(screen.getByText('hello again')).toBeInTheDocument();
    expect(screen.queryByText('hello back')).not.toBeInTheDocument();
    expect(screen.getByText(/1 couldn’t be confirmed as yours/)).toBeInTheDocument();

    // Check (dry run)
    fireEvent.click(screen.getByRole('button', { name: 'Check 2 messages' }));
    const del = await screen.findByRole('button', { name: 'Delete 2 messages' });
    expect(fake.calls.filter((c) => c.startsWith('dry:'))).toEqual(['dry:k3', 'dry:k1']);
    expect(screen.getAllByText('Ready')).toHaveLength(2);

    // Delete asks first, and Cancel backs out.
    fireEvent.click(del);
    expect(screen.getByText('Unsend 2 messages for everyone?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fake.calls.some((c) => c.startsWith('live:'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, unsend' }));
    expect(await screen.findByText('Deleted 2 messages.')).toBeInTheDocument();
    expect(fake.calls.filter((c) => c.startsWith('live:'))).toEqual(['live:k3', 'live:k1']);
    expect((await loadLog()).map((r) => r.key)).toEqual(['k3', 'k1']);

    // Searching again leaves out what was already deleted.
    fireEvent.click(screen.getByRole('button', { name: 'Find more messages' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Find my messages' }));
    expect(await screen.findByText(/Nothing matches/)).toBeInTheDocument();
    expect(screen.getByText(/2 deleted earlier are left out/)).toBeInTheDocument();
    expect(fake.calls.filter((c) => c.startsWith('live:'))).toHaveLength(2);
  });

  it('Stop pauses the run, and Continue picks it up again', async () => {
    const find = await openAlice();
    fireEvent.click(find);
    fireEvent.click(await screen.findByRole('button', { name: 'Check 2 messages' }));
    await screen.findByRole('button', { name: 'Delete 2 messages' });

    fake.hangDeletes = true;
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, unsend' }));
    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      fake.release?.();
    });
    expect(await screen.findByText(/Stopped\. Nothing else will be touched/)).toBeInTheDocument();

    fake.hangDeletes = false;
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Deleted 2 messages.')).toBeInTheDocument();
  });

  it('changing a filter clears the old results', async () => {
    const find = await openAlice();
    fireEvent.click(find);
    expect(await screen.findByText('messages match')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Last 30 days'));
    expect(screen.queryByText('messages match')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find my messages' })).toBeEnabled();
  });

  it('blocks an impossible custom date range', async () => {
    await openAlice();
    fireEvent.click(screen.getByLabelText('Custom dates'));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-05' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('The start date is after the end date.');
    expect(screen.getByRole('button', { name: 'Find my messages' })).toBeDisabled();
  });

  it('goes back to the chat list', async () => {
    await openAlice();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to chats' }));
    });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Your chats' })).toBeInTheDocument(),
    );
  });
});

describe('safety between chats and sessions', () => {
  it('never shows or acts on another chat’s results', async () => {
    const find = await openAlice();
    fireEvent.click(find);
    fireEvent.click(await screen.findByRole('button', { name: 'Check 2 messages' }));
    await screen.findByRole('button', { name: 'Delete 2 messages' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to chats' }));
    });
    fireEvent.click(await screen.findByRole('button', { name: /Person 1/ }));
    expect(await screen.findByRole('button', { name: 'Find my messages' })).toBeInTheDocument();
    expect(screen.queryByText('hello world')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();

    fake.calls.length = 0;
    await act(async () => {
      await startRun('live');
    });
    expect(fake.calls).toEqual([]);
  });

  it('a double click starts only one check', async () => {
    const find = await openAlice();
    fireEvent.click(find);
    const check = await screen.findByRole('button', { name: 'Check 2 messages' });
    fireEvent.click(check);
    fireEvent.click(check);
    await screen.findByRole('button', { name: 'Delete 2 messages' });
    expect(fake.calls.filter((c) => c.startsWith('dry:'))).toEqual(['dry:k3', 'dry:k1']);
  });

  it('Stop during a search discards it', async () => {
    const find = await openAlice();
    await act(async () => {
      fireEvent.click(find);
      await stopFinding();
    });
    expect(screen.getByRole('button', { name: 'Find my messages' })).toBeEnabled();
    expect(screen.queryByText('hello world')).not.toBeInTheDocument();
    expect(useAppStore.getState().matchedMessages).toEqual([]);
  });

  it('blocks searching in one chat while another is being cleaned', async () => {
    const find = await openAlice();
    fireEvent.click(find);
    fireEvent.click(await screen.findByRole('button', { name: 'Check 2 messages' }));
    await screen.findByRole('button', { name: 'Delete 2 messages' });
    fake.hangDeletes = true;
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, unsend' }));
    await screen.findByRole('progressbar');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to chats' }));
    });
    expect(await screen.findByText(/Deleting messages with Alice Johnson/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Person 1/ }));
    expect(await screen.findByText(/Busy with Alice Johnson/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Find my messages' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open Alice Johnson' }));
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
      fake.release?.();
    });
    expect(await screen.findByRole('button', { name: 'Cancel run' })).toBeInTheDocument();
  });
});

describe('after reopening the panel', () => {
  it('restores a paused run with its list, and continues it', async () => {
    const record = createRun({
      runId: 'saved',
      mode: 'live',
      filters: { keyword: 'hello' },
      batchCap: 25,
      conversation: { threadId: 't0', name: 'Alice Johnson' },
      messages: [
        { id: 'k1', author: 'me', text: 'hello world', timestamp: day(2, 10), position: 0 },
      ],
      now: 1,
    });
    // Still "running" in storage: the panel was closed in the middle of it.
    await saveRun(record);
    vi.resetModules();
    const { default: FreshApp } = await import('../App');
    render(<FreshApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText(/Paused because the Messenger tab/)).toBeInTheDocument();
    expect(screen.getByText('hello world')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Deleted 1 message.')).toBeInTheDocument();
  });
});
