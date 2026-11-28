import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { containsCredentialUrl, redactUrl } from '../../core/security/redact.js';
import { FIXTURES_DIR } from '../helpers/golden.js';

describe('redactUrl', () => {
  it('remove usuário e token de URLs https', () => {
    expect(redactUrl('https://user:secret@gitlab.com/acme/repo.git')).toBe(
      'https://***@gitlab.com/acme/repo.git',
    );
  });

  it('remove token sem usuário e preserva o restante do texto', () => {
    expect(redactUrl('url = https://tok-abc123@host/x.git # ok')).toBe('url = https://***@host/x.git # ok');
  });

  it('não altera URLs sem credencial nem e-mails soltos', () => {
    const text = 'veja https://github.com/vinigomes/structcraft e fale com dev@example.com';
    expect(redactUrl(text)).toBe(text);
  });

  it('trata várias URLs no mesmo texto', () => {
    expect(redactUrl('a https://u:p@h1/x b ssh://k@h2/y')).toBe('a https://***@h1/x b ssh://***@h2/y');
  });

  it('remove a credencial falsa do fixture de submodule', () => {
    const gitmodules = readFileSync(join(FIXTURES_DIR, 'submodule', '.gitmodules'), 'utf8');
    expect(containsCredentialUrl(gitmodules)).toBe(true);
    const redacted = redactUrl(gitmodules);
    expect(redacted).not.toContain('FAKE-TOKEN');
    expect(redacted).not.toContain('ci-bot');
    expect(containsCredentialUrl(redacted)).toBe(false);
  });
});
