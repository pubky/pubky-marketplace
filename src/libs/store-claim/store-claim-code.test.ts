import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildStoreClaimCodeIntakeScript,
  clearStoreClaimCode,
  isValidStoreClaimCode,
  normalizeStoreClaimCode,
  normalizeValidStoreClaimCode,
  saveStoreClaimCode,
  STORE_CLAIM_CODE_SESSION_KEY,
  type StoreClaimCodeValidationError,
  subscribeStoreClaimCodeChange,
  validateStoreClaimCode,
} from './store-claim-code';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const OPERATOR_CODE_WITH_U = `${CROCKFORD.slice(0, 31)}U`;
const VALID_HEX = '0123456789ABCDEF'.repeat(4);

describe('store claim code', () => {
  it.each([
    ['0123-4567-89ab-cdef-ghjk-mnpq-rstv-wxyz', CROCKFORD],
    ['abcd efgh', 'ABCDEFGH'],
    ['oil', '011'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeStoreClaimCode(input)).toBe(expected);
  });

  it('accepts Crockford base32 after normalizing hyphens and lowercase', () => {
    const grouped = CROCKFORD.toLowerCase().match(/.{4}/g)?.join('-') ?? '';
    expect(normalizeValidStoreClaimCode(grouped)).toBe(CROCKFORD);
  });

  it('accepts an operator-configured 32-character code containing U that meets the distinct-character rule', () => {
    const grouped = OPERATOR_CODE_WITH_U.toLowerCase().match(/.{4}/g)?.join('-') ?? '';
    expect(normalizeValidStoreClaimCode(grouped)).toBe(OPERATOR_CODE_WITH_U);
    expect(isValidStoreClaimCode(OPERATOR_CODE_WITH_U)).toBe(true);
    expect(validateStoreClaimCode(OPERATOR_CODE_WITH_U)).toBeNull();
  });

  it('accepts 64 hexadecimal characters with at least ten distinct characters after normalizing case', () => {
    expect(normalizeValidStoreClaimCode(VALID_HEX.toLowerCase())).toBe(VALID_HEX);
    expect(validateStoreClaimCode(VALID_HEX)).toBeNull();
  });

  it.each<[string, StoreClaimCodeValidationError]>([
    ['', 'length'],
    ['A'.repeat(26), 'length'],
    ['A'.repeat(40), 'length'],
    [`${CROCKFORD.slice(0, 30)}\u00df`, 'length'],
    [`${CROCKFORD.slice(0, 31)}!`, 'alphabet-32'],
    [`${CROCKFORD.slice(0, 31)}\u00df`, 'alphabet-32'],
    [`${VALID_HEX.slice(0, 63)}G`, 'alphabet-64'],
    [`${VALID_HEX.slice(0, 63)}U`, 'alphabet-64'],
    ['A'.repeat(32), 'distinct'],
    ['A'.repeat(64), 'distinct'],
    [`${'012345678'.repeat(3)}01234`, 'distinct'],
    [`${'012345678'.repeat(7)}0`, 'distinct'],
    [`${'012345678O'.repeat(3)}01`, 'distinct'],
    [`${'012345678I'.repeat(3)}01`, 'distinct'],
    [`${'012345678L'.repeat(3)}01`, 'distinct'],
  ])('rejects malformed or low-entropy code %s with reason %s', (code, expectedReason) => {
    const normalized = normalizeStoreClaimCode(code);
    expect(validateStoreClaimCode(normalized)).toBe(expectedReason);
    expect(isValidStoreClaimCode(normalized)).toBe(false);
  });
});

describe('store claim code intake script', () => {
  beforeEach(() => {
    vi.stubGlobal('isSecureContext', true);
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/setup');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stores the decoded code and removes the fragment synchronously', () => {
    window.history.replaceState(null, '', '/setup?from=link#claim=abc%20def');

    new Function(buildStoreClaimCodeIntakeScript())();

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe('abc def');
    expect(window.location.pathname).toBe('/setup');
    expect(window.location.search).toBe('?from=link');
    expect(window.location.hash).toBe('');
  });

  it('does not store the code in an insecure context but still removes the fragment', () => {
    vi.stubGlobal('isSecureContext', false);
    window.history.replaceState(null, '', '/setup?from=link#claim=abc');

    new Function(buildStoreClaimCodeIntakeScript())();

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
    expect(window.location.search).toBe('?from=link');
    expect(window.location.hash).toBe('');
  });

  it('removes any stored code when an empty #claim= fragment is loaded', () => {
    window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, CROCKFORD);
    window.history.replaceState(null, '', '/setup#claim=');

    new Function(buildStoreClaimCodeIntakeScript())();

    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('clears a pre-existing valid code and notifies subscribers when initial #claim has malformed percent-encoding', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStoreClaimCodeChange(listener);
    window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, CROCKFORD);
    window.history.replaceState(null, '', '/setup#claim=%E0%A4%A');

    try {
      new Function(buildStoreClaimCodeIntakeScript())();

      expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
      expect(window.location.hash).toBe('');
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it('leaves storage untouched without a fragment', () => {
    new Function(buildStoreClaimCodeIntakeScript())();
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  it('scrubs the fragment when storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    window.history.replaceState(null, '', '/setup#claim=abc');

    new Function(buildStoreClaimCodeIntakeScript())();

    expect(window.location.hash).toBe('');
  });

  it('leaves a non-claim fragment alone', () => {
    window.history.replaceState(null, '', '/setup#section=identity');
    new Function(buildStoreClaimCodeIntakeScript())();
    expect(window.location.hash).toBe('#section=identity');
    expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
  });

  describe('on a same-document fragment change', () => {
    const listeners: EventListenerOrEventListenerObject[] = [];

    beforeEach(() => {
      const add = window.addEventListener.bind(window);
      const record = (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        if (type === 'hashchange') listeners.push(listener);
        add(type, listener, options);
      };
      vi.spyOn(window, 'addEventListener').mockImplementation(record as typeof window.addEventListener);
    });

    afterEach(() => {
      for (const listener of listeners.splice(0)) window.removeEventListener('hashchange', listener);
    });

    it('stores and scrubs a claim fragment added after a load elsewhere', () => {
      const listener = vi.fn();
      const unsubscribe = subscribeStoreClaimCodeChange(listener);
      try {
        window.history.replaceState(null, '', '/marketplace');
        new Function(buildStoreClaimCodeIntakeScript())();

        window.history.replaceState(null, '', '/setup#claim=later');
        window.dispatchEvent(new HashChangeEvent('hashchange'));

        expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBe('later');
        expect(window.location.hash).toBe('');
        expect(listener).toHaveBeenCalledTimes(1);
      } finally {
        unsubscribe();
      }
    });

    it('clears a pre-existing valid code and notifies subscribers on malformed same-document hashchange', () => {
      const listener = vi.fn();
      const unsubscribe = subscribeStoreClaimCodeChange(listener);
      window.sessionStorage.setItem(STORE_CLAIM_CODE_SESSION_KEY, CROCKFORD);
      try {
        new Function(buildStoreClaimCodeIntakeScript())();

        window.history.replaceState(null, '', '/setup#claim=%E0%A4%A');
        window.dispatchEvent(new HashChangeEvent('hashchange'));

        expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
        expect(window.location.hash).toBe('');
        expect(listener).toHaveBeenCalledTimes(1);
      } finally {
        unsubscribe();
      }
    });

    it('ignores a claim fragment outside setup', () => {
      const listener = vi.fn();
      const unsubscribe = subscribeStoreClaimCodeChange(listener);
      try {
        new Function(buildStoreClaimCodeIntakeScript())();

        window.history.replaceState(null, '', '/marketplace#claim=elsewhere');
        window.dispatchEvent(new HashChangeEvent('hashchange'));

        expect(window.sessionStorage.getItem(STORE_CLAIM_CODE_SESSION_KEY)).toBeNull();
        expect(window.location.hash).toBe('#claim=elsewhere');
        expect(listener).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    });
  });

  it('notifies subscribers on save, clear, and matching storage events', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeStoreClaimCodeChange(listener);
    try {
      saveStoreClaimCode(CROCKFORD);
      clearStoreClaimCode();
      window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', storageArea: window.sessionStorage }));
      window.dispatchEvent(
        new StorageEvent('storage', { key: STORE_CLAIM_CODE_SESSION_KEY, storageArea: window.sessionStorage }),
      );
      window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: window.sessionStorage }));

      expect(listener).toHaveBeenCalledTimes(4);
    } finally {
      unsubscribe();
    }
  });
});
