import { describe, it, expect } from 'vitest';
import { classifyAuthorship, isLikelyMyMessage, type AuthorshipSignals } from './authorship';

describe('authorship heuristics', () => {
  it('detects by aria-label', () => {
    const el = document.createElement('div');
    el.setAttribute('aria-label', 'You: hello');
    expect(isLikelyMyMessage(el)).toBe(true);
  });

  it('detects by class name', () => {
    const el = document.createElement('div');
    el.className = 'message outgoing self';
    expect(isLikelyMyMessage(el)).toBe(true);
  });

  it('detects by data-testid', () => {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'mw_message_row outgoing');
    expect(isLikelyMyMessage(el)).toBe(true);
  });

  it('falls back to false when unknown', () => {
    const el = document.createElement('div');
    el.textContent = 'hello there';
    expect(isLikelyMyMessage(el)).toBe(false);
  });
});

describe('classifyAuthorship', () => {
  const none: AuthorshipSignals = {
    outgoingMarker: false,
    youLabel: false,
    alignedEnd: null,
    incomingSender: false,
    unsent: false,
  };

  it('needs two independent positive signals for "me"', () => {
    expect(classifyAuthorship({ ...none, youLabel: true, alignedEnd: true })).toBe('me');
    expect(classifyAuthorship({ ...none, outgoingMarker: true, youLabel: true })).toBe('me');
    expect(classifyAuthorship({ ...none, outgoingMarker: true, alignedEnd: true })).toBe('me');
  });

  it('treats a single positive signal as unknown', () => {
    expect(classifyAuthorship({ ...none, youLabel: true })).toBe('unknown');
    expect(classifyAuthorship({ ...none, alignedEnd: true })).toBe('unknown');
    expect(classifyAuthorship({ ...none, outgoingMarker: true })).toBe('unknown');
  });

  it('treats any contradiction as unknown', () => {
    expect(
      classifyAuthorship({ ...none, youLabel: true, alignedEnd: true, incomingSender: true }),
    ).toBe('unknown');
    expect(
      classifyAuthorship({ ...none, outgoingMarker: true, youLabel: true, alignedEnd: false }),
    ).toBe('unknown');
  });

  it('classifies clear incoming messages as them', () => {
    expect(classifyAuthorship({ ...none, incomingSender: true })).toBe('them');
    expect(classifyAuthorship({ ...none, alignedEnd: false })).toBe('them');
  });

  it('never classifies an unsent placeholder as mine', () => {
    expect(
      classifyAuthorship({
        outgoingMarker: true,
        youLabel: true,
        alignedEnd: true,
        incomingSender: false,
        unsent: true,
      }),
    ).toBe('unknown');
  });

  it('is unknown with no evidence at all', () => {
    expect(classifyAuthorship(none)).toBe('unknown');
  });
});

describe('isLikelyMyMessage (display hint only)', () => {
  it('does not treat "message" or other substrings as "me"', () => {
    const el = document.createElement('div');
    el.className = 'message time frame';
    expect(isLikelyMyMessage(el)).toBe(false);
  });

  it('ignores message text, which anyone can type', () => {
    const el = document.createElement('div');
    el.textContent = 'You: I wrote this';
    expect(isLikelyMyMessage(el)).toBe(false);
  });
});
