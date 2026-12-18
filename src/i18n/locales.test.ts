import { describe, expect, it } from 'vitest';
import { isLanguage, resolveLanguage } from './locales';

describe('language selection', () => {
  it('uses the deployment locale after cookie and browser preferences on standalone and embedded requests', () => {
    expect(resolveLanguage(undefined, 'fr', 'pt_BR')).toBe('pt-PT');
    expect(resolveLanguage(undefined, 'fr', '  pt_PT ')).toBe('pt-PT');
    expect(resolveLanguage(undefined, null, 'pt_AO')).toBe('pt-PT');
    expect(resolveLanguage('tr', 'pt-PT', 'es')).toBe('tr');
    expect(resolveLanguage(undefined, 'id-ID', 'pt_BR')).toBe('id');
    expect(resolveLanguage(undefined, null, 'fr_FR')).toBe('en-US');
  });

  it('ignores a saved Brazilian Portuguese preference while the catalog is withheld', () => {
    expect(isLanguage('pt-BR')).toBe(false);
    expect(resolveLanguage('pt-BR', null)).toBe('en-US');
    expect(resolveLanguage('pt-BR', 'es')).toBe('es');
    expect(resolveLanguage('pt-BR', 'pt-BR, en;q=0.8')).toBe('pt-PT');
  });

  it.each([
    ['pt-PT', 'es', 'pt-PT'],
    [undefined, 'fr, tr;q=0.7, es;q=0.9', 'es'],
    ['unsupported', 'pt-PT, pt;q=0.8', 'pt-PT'],
    [undefined, 'pt, en;q=0.8', 'pt-PT'],
    [undefined, 'pt-BR', 'pt-PT'],
    [undefined, 'pT-AO', 'pt-PT'],
    [undefined, 'id-ID', 'id'],
    [undefined, 'TR-tr', 'tr'],
    [undefined, 'de, tr;q=0, es;q=invalid', 'en-US'],
    ['constructor', null, 'en-US'],
  ])('resolves preference %s and browser languages %s to %s', (saved, browser, expected) => {
    expect(resolveLanguage(saved ?? undefined, browser ?? null)).toBe(expected);
  });
});
