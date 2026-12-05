# Bulk Message Deleter

Messenger only lets you unsend one message at a time. This Chrome extension finds your own
messages in a chat, checks each one, and unsends them in bulk at a careful pace.

> Status: the code that reads Messenger's page has not yet been verified against the live site.
> Try it first on a chat with a few throwaway messages.

## How it works

1. **Pick a chat** from the side panel. Profile pictures are shown, and your own at the top.
2. **Find** your messages: all time, last 30 days, older than a year, or custom dates, plus an
   optional word or phrase. "More options" has time of day, text only, and the batch size.
3. **Check** them. Each message's menu is opened to confirm you can unsend it, then closed.
   Nothing is deleted.
4. **Delete** the checked messages, after one confirmation. You can stop at any time.

Only messages that are clearly yours are ever listed, and only checked ones are deleted.

## Install

```bash
npm install
npm run build
```

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose the
`dist` folder. Then open [facebook.com/messages](https://www.facebook.com/messages) and click the
extension's toolbar icon.

## Good to know

- **Unsending is for everyone and can't be undone.** Messenger shows "You unsent a message".
- **Keep the Messenger tab visible and the side panel open** while it works. If either goes away,
  the run pauses and you can continue later.
- **Pacing:** a random 0.4 to 1.2 s pause between actions, and a pause after every 25 deletions
  (adjustable). It also stops if Messenger shows a warning.
- **Deletion log:** every unsent message is recorded; download it as CSV from the panel.
- **English Messenger only**, one chat at a time, and dates come from the time divider above each
  group of messages.
- Facebook may limit accounts that act quickly, and automation may conflict with Meta's terms.

## Privacy

Everything stays in your browser. The extension has no server and sends nothing. Profile pictures
load directly from Facebook. Run state and the deletion log are kept in `chrome.storage.local`.

## If something isn't found

Open **Having trouble?** under the chat list and press **Check page**. It shows which parts of
Messenger's page were found. Every page selector lives in
[`src/content/adapters/messenger.ts`](src/content/adapters/messenger.ts).

## Development

```bash
npm run check   # lint, typecheck, unit tests, build
npm test        # tests in watch mode
```
