# Plan: real Messenger adapter + deletion engine

Status: Phase 1 (plan only, no code). Each later phase is one commit, then stops for review.

## 0. What the repo actually does today (findings)

These change the plan, so they come first.

1. **The side panel never reaches the content script.** `PeopleList` and `ConversationActions` call
   `sendMessage` → `chrome.runtime.sendMessage`, which goes to the service worker, not to tabs.
   `background.js` answers every message with `{ ok: true }`, so `getPeople` returns no people even with
   the mock `content.js`. Content scripts only get messages through `chrome.tabs.sendMessage(tabId, …)`.
2. **The content script is `public/content.js`, not `src/content.js`.** Files in `public/` are copied
   as they are, so the content script can't import `src/logic/authorship.ts` or anything else in TypeScript.
   It needs its own build entry.
3. **The baseline is red, which conflicts with "lint and tests pass at every commit":**
   - `npm ci` fails because `package-lock.json` is out of sync with `package.json`. It's missing
     zustand, framer-motion, fuse.js, @tanstack/react-virtual and @types/chrome. These are already
     declared dependencies, not new ones.
   - `tsc` fails: `"ignoreDeprecations": "6.0"` isn't valid on the installed TS 5.9. Removing the
     option makes `tsc --noEmit` pass cleanly.
   - `eslint` reports 51 errors: 39 are Prettier formatting and fix automatically. The other 12 are real:
     `useVirtualizer` is called conditionally (rules-of-hooks), there are 5 unassociated `<label>`s,
     2 `any`s, plus `no-use-before-define`, an unused `role` var, a useless escape, `prefer-destructuring`
     and `no-lonely-if`.
   - 1 test fails outside UTC: `filters.test.ts` "time window including overnight". The fixtures are
     UTC instants, but `buildPredicate` reads local hours.
4. **Date filtering mixes time zones.** `new Date('2023-05-02')` parses as UTC midnight, but the time
   window and histogram use local time. In UTC+6, "From 2023-05-02" starts at 06:00 local. This is in
   the definition of done (filter by date range), so it gets fixed.
5. **`isLikelyMyMessage` is unsafe to drive deletion.** `/outgoing|own|self|me|yours/` on `className`
   matches any class that contains "me", such as "message", "frame" or "time". The existing test passes
   `'message outgoing self'`, which already matches on "message". `/^you\s*:/` on text matches when
   the _other_ person types "You: …". It never returns "don't know". Under the rule that ambiguous
   authorship means skip, it can't be the deletion gate as it stands.
6. Clicking the toolbar icon does nothing, because `openPanelOnActionClick` is never set.
   `overlay.css` is unused. The `tabs` permission is probably unneeded: `tabs.query` gives tab ids
   without it, and the host permissions already cover the URLs.

## Phase 0 (proposed, before Phase 2): get to green

This adds no dependencies and doesn't change behaviour beyond the two bugs named. One commit:

- `npm install` to sync `package-lock.json` (only the lockfile changes; `package.json` stays the same).
- `tsconfig.json`: drop `ignoreDeprecations`.
- `prettier --write` on `src/` and `public/`.
- `PeopleList.tsx`: always call `useVirtualizer` and render virtual rows only when there are more
  than 50 items.
- `ConversationActions.tsx`: `htmlFor`/`id` on labels, and a typed response instead of `as any`.
- `extensionApi.ts`: move `dispatchShimMessage` above its first use.
- `filters.ts`: parse `yyyy-mm-dd` as a **local** date, plus the destructuring and lonely-if fixes.
- `filters.test.ts`: build fixtures with local-time constructors. The assertions stay unchanged.
- `authorship.ts`: lint-only fixes now; the logic changes in Phase 3.
- `package.json` scripts: add `"typecheck": "tsc --noEmit"` and `"test:run": "vitest run"`. The
  gate for every commit is `npm run lint && npm run typecheck && npm run test:run && npm run build`.

## 1. Architecture

```
 Side panel (React, owns ALL run state)            Content script (stateless between steps)
 ┌──────────────────────────────────┐  tabs.sendMessage   ┌───────────────────────────────────┐
 │ store/appStore.ts  (UI + run)     │ ───────────────────►│ content/index.ts  (router, abort,  │
 │ run/engine.ts      (the loop)     │   one short step    │                    try/catch wall) │
 │ logic/runMachine.ts (pure reducer)│ ◄───────────────────│ content/adapters/messenger.ts     │
 │ run/persistence.ts (storage.local)│   AdapterResult<T>  │   SELECTORS + adapter functions    │
 └──────────────────────────────────┘                     └───────────────────────────────────┘
 Service worker: enables the panel on FB/Messenger tabs, opens it on icon click. Nothing else.
```

- **The side panel talks to the tab directly** through new `extensionApi` functions
  (`getActiveTabId`, `sendToTab`). The worker isn't on the message path, so if it dies mid-run
  nothing is lost.
- **Every content-script call is one short, bounded step:** list, open, extract, or delete one
  message. The loop, pacing between steps, batch cap, persistence and abort all live in the panel. The
  content script re-queries the DOM at the start of every step and keeps no element references
  between steps or across awaits that can re-render.
- **The panel never trusts its own cached records when it acts.** For each delete, the content script
  rebuilds the target from the live DOM and re-checks the key, authorship and "not already unsent"
  before clicking anything.
- **Build:** a second Vite pass in library mode builds `src/content/index.ts` into
  `dist/content.js` as an IIFE (MV3 content scripts can't be ES modules). That's a new
  `vite.content.config.ts`, and the `build` script becomes `vite build && vite build -c
vite.content.config.ts`. No new dependency. `public/content.js` is deleted.
  `background.js` stays plain JS in `public/`.

## 2. Files by phase

| Phase | New                                                                                                                                                                                                                | Changed                                                                                                                                                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0     | —                                                                                                                                                                                                                  | lockfile, `tsconfig.json`, `package.json` (scripts), `PeopleList.tsx`, `ConversationActions.tsx`, `extensionApi.ts`, `filters.ts`, `filters.test.ts`, `authorship.ts` (lint only), formatting                                                                                                                                                          |
| 2     | `src/content/index.ts`, `src/content/adapters/messenger.ts`, `src/content/parse.ts` + `parse.test.ts`, `src/content/debug.ts`, `src/extension/shared/protocol.ts`, `src/logic/pacing.ts`, `vite.content.config.ts` | `extensionApi.ts` (+`getActiveTabId`, `sendToTab`, `ensureContentScript`, `storageGet/Set`), `appStore.ts` (+`debug`, `Person.hasAttachment`, `peopleError`), `App.tsx` (debug toggle), `PeopleList.tsx` (tab messaging, error state, "load more"), `background.js` (thin), `manifest.json`, `package.json` (build script); delete `public/content.js` |
| 3     | —                                                                                                                                                                                                                  | `authorship.ts` (+`classifyAuthorship`), `authorship.test.ts` (+cases), `messenger.ts` (+open/extract), `parse.ts` (+separator timestamps, `messageKey`), `appStore.ts` (`Message` type), `filters.ts` (null-timestamp rule), `ConversationActions.tsx` (tab messaging, render the exact match list)                                                   |
| 4     | `src/logic/runMachine.ts`, `src/run/engine.ts`                                                                                                                                                                     | `messenger.ts` (+locate/delete), `content/index.ts` (abort), `appStore.ts` (run slice, `batchCap`), `ConversationActions.tsx` (Delete / Abort / Resume, batch-cap input)                                                                                                                                                                               |
| 5     | `src/run/persistence.ts`, `src/logic/csv.ts`                                                                                                                                                                       | `engine.ts` (dry mode, match-set gate, resume), `ConversationActions.tsx` (Dry run, Download log), `App.tsx` (restore a persisted run on open)                                                                                                                                                                                                         |
| 6     | `docs/store-listing.md`, `docs/permissions.md`                                                                                                                                                                     | `README.md`, `manifest.json` (description, permission trim)                                                                                                                                                                                                                                                                                            |

## 3. Adapter boundary: `src/content/adapters/messenger.ts`

Every Messenger DOM selector lives here and nowhere else. `authorship.ts` gets **signals**
(plain data) from the adapter and never queries the DOM itself for the deletion path.

```ts
/** One DOM-matching rule. `label` matches aria-label/text for elements CSS can't target. */
export type SelectorSpec = { css: string; label?: RegExp };

/**
 * Every entry carries a comment saying what it targets, plus `// TODO verify`.
 * Candidate values are written in Phase 2/3 and corrected against the live page.
 */
export const SELECTORS = {
  // ── chats list ──
  conversationList, // scroll container of the chats list
  conversationRow, // one chat entry
  conversationLink, // <a> carrying the thread href (thread id source)
  conversationName, // display name inside a row
  conversationAge, // "3h" / "Mon" / "Jan 3" label inside a row
  conversationPreview, // last-message preview text (attachment flag source)
  conversationUnread, // unread marker
  // ── open thread ──
  messagePane, // scroll container of the open thread
  messageRow, // one message row
  messageBubble, // bubble element (geometry + text root)
  messageText, // text node(s) inside a bubble
  messageAttachment, // image / video / file / audio inside a bubble
  timeSeparator, // centered timestamp divider between message groups
  outgoingMarker, // any element/attr Messenger uses only on own messages
  incomingSender, // sender avatar / name shown only on others' messages
  unsentPlaceholder, // "You unsent a message" row (never re-delete)
  // ── actions ──
  moreButton, // hover "More" (…) button on a bubble
  actionMenu, // the popup menu
  menuItemUnsend, // "Unsend" item (only present on own messages)
  menuItemRemoveForYou, // "Remove for you" (present on others' messages)
  unsendForEveryone, // radio option in the unsend dialog
  confirmButton, // dialog confirm button
  // ── page state ──
  blockingDialog, // rate-limit / "try again later" / checkpoint dialogs
  loginWall, // logged-out page
} satisfies Record<string, SelectorSpec>;
export type SelectorKey = keyof typeof SELECTORS;

export type SelectorMiss = { key: SelectorKey; scope: string };
export type AdapterError =
  | 'not-messenger'
  | 'not-logged-in'
  | 'pane-not-found'
  | 'target-not-found'
  | 'not-own'
  | 'menu-not-found'
  | 'assert-failed'
  | 'blocked'
  | 'aborted'
  | 'unexpected';
export type AdapterResult<T> =
  | { ok: true; data: T; misses: SelectorMiss[] } // partial data is still ok: true
  | { ok: false; error: AdapterError; detail: string; misses: SelectorMiss[] };

export type AdapterContext = {
  debug: boolean;
  isAborted: () => boolean; // checked between every action
  pause: () => Promise<void>; // randomized 400–1200 ms
};

export type ConversationRecord = {
  threadId: string;
  href: string;
  name: string;
  lastActivityTs: number | null;
  lastActivityLabel: string;
  hasAttachment: boolean;
  unread: boolean;
};
export type MessageRecord = {
  key: string; // stable fingerprint, see parse.ts
  threadId: string;
  author: Authorship; // 'me' | 'them' | 'unknown'
  text: string;
  hasAttachment: boolean;
  unsent: boolean;
  timestamp: number | null;
  timestampLabel: string;
};
export type DeleteOutcome = {
  key: string;
  mode: 'dry' | 'live';
  result: 'deleted' | 'verified'; // verified = dry run reached the confirm step's precondition
  before: number;
  after: number; // occurrences of key before/after (assertion evidence)
  attempts: 1 | 2;
};

export function probe(ctx: AdapterContext): Promise<AdapterResult<Record<SelectorKey, number>>>;
export function listConversations(
  ctx: AdapterContext,
  opts: { maxConversations: number; maxScrolls: number },
): Promise<AdapterResult<ConversationRecord[]>>;
export function openConversation(
  ctx: AdapterContext,
  threadId: string,
): Promise<AdapterResult<{ threadId: string }>>;
export function extractMessages(
  ctx: AdapterContext,
  threadId: string,
  opts: { stopBeforeTs: number | null; maxScrolls: number },
): Promise<AdapterResult<MessageRecord[]>>;
export function deleteMessage(
  ctx: AdapterContext,
  threadId: string,
  key: string,
  mode: 'dry' | 'live',
): Promise<AdapterResult<DeleteOutcome>>;
```

**Fail soft:** one internal `q(key, root)`/`qa(key, root)` pair does every lookup. A miss is pushed
onto `misses` and logged with `console.warn('[BMD] selector miss', key, scope)` whether or not debug
is on. Adapter functions catch everything and return `ok: false`. `content/index.ts` adds a second
catch around every handler, so nothing throws into the UI. A miss that stops a step (for example
`messagePane`) returns `ok: false`. A miss on an optional field (for example `conversationAge`)
returns the record with a `null` field.

**Pure helpers in `src/content/parse.ts` (unit tested):** `parseThreadIdFromHref`,
`parseListAge(label, now)` for strings like "5m", "3h", "Mon", "Jan 3" or "Jan 3, 2023",
`parseSeparatorTimestamp(label, now)`, `normalizeText`, and
`messageKey({ threadId, timestampBucket, text, attachmentKind, ordinal })`, a sync FNV-1a hash with no
dependency. Timestamp text is locale-specific: v1 parses English. If a label doesn't parse, the
result is `null`, never a guess.

**Message timestamps:** Messenger rows generally show only group separators, not one timestamp per
message. Each message gets the most recent separator above it, so a timestamp is only as precise as
its separator. When any date or time filter is active, a message with a `null` timestamp is
**excluded** from the match set.

## 4. Authorship (extend `src/logic/authorship.ts`)

```ts
export type Authorship = 'me' | 'them' | 'unknown';
export type AuthorshipSignals = {
  outgoingMarker: boolean; // SELECTORS.outgoingMarker present on the row
  alignedEnd: boolean | null; // bubble centre is right of pane centre (null if unmeasurable)
  incomingSender: boolean; // avatar/sender name present → strong "them"
  youLabel: boolean; // aria-label explicitly attributes the row to "You"
  unsent: boolean; // placeholder row → never actionable
};
export function classifyAuthorship(s: AuthorshipSignals): Authorship;
export function isLikelyMyMessage(el: Element): boolean; // kept, tightened, delegates to classify
```

- `'me'` requires **at least two independent positive signals and no negative signal**. Any conflict
  gives `'unknown'`. `unsent` always gives `'unknown'`, so placeholders are never targets.
- Only `'me'` gets through. `filters.ts` already ends in `m.author === 'me'`, and that stays.
- **Final check when acting:** the adapter only clicks when the menu offers **Unsend**. A menu with
  only "Remove for you" means the message isn't mine, so it's skipped with `not-own`.
- `isLikelyMyMessage` keeps its 4 existing tests green. Regexes become word-bounded so "message" no
  longer counts as "me". It is not used on the deletion path.

## 5. Pacing, cap, abort

- `src/logic/pacing.ts`: `randomDelayMs(rng = Math.random, min = 400, max = 1200)` and
  `sleep(ms, isAborted)`. `sleep` polls about every 50 ms and returns early on abort.
- **Inside a delete step:** a pause before each of hover, open menu, choose Unsend, choose
  "for everyone", and confirm. **Between steps:** another pause in the panel. Scroll loads in
  list and extract are paced the same way.
- **Batch cap:** default 25, settable from 1 to 200 in the panel. It counts live deletions (dry
  verifications in dry mode) per run segment. Hitting it moves the run to `paused` with reason `cap`,
  and "Continue next batch" resumes.
- **Abort:** the panel stops issuing steps and sends `{ type: 'abort' }`. The content script sets a
  flag that it checks before every action. If a menu or dialog is open, it presses Escape and
  returns `aborted`. The run goes to `paused` (reason `user`) and stays resumable.

## 6. Run-state machine (side panel; persisted from Phase 5)

The existing `RunState` union (`idle | previewing | running | paused | error | done`) is kept and
gets two new fields: `runMode: 'dry' | 'live'` and `pauseReason`.

```
 idle ──Preview──► previewing ──ok──► idle (previewStats set = "previewed")
                        └─fatal──► error
 previewed ──Dry run──► running(dry) ──all targets resolved──► done(dry) → sets verifiedMatchHash
 done(dry) & verifiedMatchHash == hash(current match set) ──Delete──► running(live) ──► done(live)
 filters change / new preview ──► verifiedMatchHash cleared → Delete disabled
 running ──Abort──► paused(user)
 running ──cap reached──► paused(cap)
 running ──blockingDialog seen──► paused(blocked)
 running ──3 consecutive conversation failures──► paused(circuit)
 running ──tab gone / navigated off Messenger──► paused(interrupted)
 panel reopened with a persisted `running` run ──► paused(interrupted)
 paused ──Resume──► running(same mode)          any ──fatal (no tab, logged out)──► error
```

**Persisted record** (`chrome.storage.local`, key `bmd.run.v1`). It's written **before** each
destructive click and again after it, so it doubles as a write-ahead log:

```ts
type TargetState = 'pending' | 'inflight' | 'deleted' | 'verified' | 'skipped' | 'failed';
type RunRecord = {
  runId: string;
  mode: 'dry' | 'live';
  createdAt: number;
  updatedAt: number;
  filters: Filters;
  matchHash: string;
  batchCap: number;
  segmentCount: number;
  state: RunState;
  pauseReason: 'user' | 'cap' | 'blocked' | 'circuit' | 'interrupted' | null;
  conversations: Array<{
    threadId: string;
    name: string;
    status: 'pending' | 'active' | 'done' | 'failed';
    error?: string;
    targets: Array<{ key: string; state: TargetState; attempts: number; reason?: string }>;
  }>;
  deletedKeys: string[]; // global; future runs/previews exclude these
};
```

`runMachine.ts` is a pure `reduce(record, event) → record` function. `engine.ts` is the only
place that does I/O: tab messages, storage and timers.

**Resume:** a target left `inflight` (the panel died mid-click) is located again. If it's gone, it's
marked `deleted` and logged. If it's present, it's retried. Every key in `deletedKeys` is skipped,
which covers "re-running after an abort skips already-deleted messages". Unsent placeholders are
`unknown` authorship, so they never match in the first place.

**CSV log:** one row is appended per `deleted` target (`runId, ts, threadId, conversation, key,
messageTimestamp, hasAttachment, text`). It's stored in `storage.local` and downloaded as a Blob,
the same way as the existing `onExport`. No `downloads` permission is needed.

**Note:** the side panel is a page, so closing it stops the run. That's covered by `paused(interrupted)`
plus resume, and the README will say so.

## 7. Failure and retry model

| Failure                                                                                                   | Where detected                                | Action                                                                                                                              |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Optional selector miss (name, age, preview)                                                               | adapter                                       | partial record, field `null`, warn + `misses[]`                                                                                     |
| Critical selector miss (`messagePane`, `conversationList`)                                                | adapter                                       | `ok:false`; the conversation is `failed`; move on                                                                                   |
| Content script unreachable                                                                                | `sendToTab`                                   | inject once with `chrome.scripting.executeScript` and retry the step; else `paused(interrupted)`                                    |
| Step exceeds 30 s                                                                                         | `sendToTab` timeout                           | counts as a failed attempt of that step                                                                                             |
| Target not found                                                                                          | `deleteMessage`                               | key in `deletedKeys` → mark `deleted`; else `skipped(not-found)`; no retry                                                          |
| Authorship not `'me'` at action time                                                                      | `deleteMessage`                               | `skipped(not-own)`; **never** retried                                                                                               |
| Menu has no Unsend                                                                                        | `deleteMessage`                               | `skipped(not-own)`; Escape closes the menu                                                                                          |
| **Post-action assertion:** the key's occurrence count didn't drop and no placeholder appeared within ~3 s | `deleteMessage`                               | **retry once** from a fresh query; second failure → target `failed`, **conversation `failed`**, continue with the next conversation |
| Rate-limit or checkpoint dialog                                                                           | `blockingDialog` before and after each action | `paused(blocked)` immediately; no auto-retry                                                                                        |
| 3 conversations fail in a row                                                                             | engine                                        | `paused(circuit)`, since the selectors are probably stale                                                                           |
| Anything thrown                                                                                           | content-script wall / engine try              | logged as `unexpected`; treated as a failed attempt                                                                                 |

## 8. Debug mode

- `appStore.debug` is a boolean toggled from the panel header and saved in `storage.local`. Every
  request carries `debug`.
- When it's on, each adapter call prints `console.groupCollapsed('[BMD] <fn>')` with a
  `console.table` of selector key → match count, the records it returned, and every miss. Matched
  elements get a 2-second outline, so you can see what each selector hit.
- `probe` runs every selector against the current page without acting. That's the tool for "verify
  against the live page together" in Phase 2.

## 9. UI changes (additive only)

- **Header:** Debug toggle.
- **PeopleList:** loads through `sendToTab`. If the active tab isn't Messenger, it shows "Open
  facebook.com/messages in this tab". "Load more" triggers scroll pagination.
- **ConversationActions:**
  - The exact match list replaces samples-only.
  - A batch-cap input.
  - Buttons: **Preview → Dry run → Delete**. Delete stays disabled until a dry run matches the
    current match set.
  - Abort, Resume, Download log.

## 10. Decisions I need from you

1. **Unsend vs Remove for you.** I recommend **Unsend → for everyone** only. "Remove for you"
   deletes nothing from the other person's side. Unsend leaves a "You unsent a message" placeholder
   for both people.
2. **Single conversation per run in the v1 UI** (the current select-one-person flow). The engine is
   built as a conversation queue, so multi-select later is UI-only. I recommend single for v1.
3. **Phase 0 as above**, including the lockfile sync and the two behaviour fixes (local-date
   parsing, and `isLikelyMyMessage` word boundaries in Phase 3).
4. **English-only Messenger UI for v1.** Menu labels and timestamps are matched as text. This will be
   documented as a limitation.
5. **End-to-end encrypted chats:** most personal chats now are, and on web they may live under a
   different URL path. History may not load without restoring the secure-storage PIN. I'll handle
   their thread URLs in `parseThreadIdFromHref` and confirm the rest on the live page in Phase 2. Flagged
   here because it could limit how far back extraction reaches.
6. **Tests:** I'll add tests for `parse.ts` and extend `authorship.test.ts` for `classifyAuthorship`.
   Do you also want tests for the pure `runMachine.reduce` and `csv.ts`? They're pure, but outside
   "adapter parsing helpers".

## 11. Risks worth knowing up front

- **Automated actions on Facebook can trigger rate limits or checkpoints.** Pacing and caps lower
  that risk but don't remove it. The `blocked` pause exists for this. Meta's terms on automation and
  Chrome Web Store review are listing risks to cover honestly in Phase 6.
- **Every selector is a guess until we check it on the live page.** Meta's class names are generated
  and change often, so selectors prefer `role`, `aria-*` and structure over classes.
