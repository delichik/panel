import { describe, expect, it } from 'vitest';
import {
  codeEditorLanguageExtension,
  inferCodeEditorLanguage,
  type CodeEditorLanguage,
} from '../codeEditorLanguage';

describe('inferCodeEditorLanguage', () => {
  it('detects YAML from path or content type', () => {
    expect(inferCodeEditorLanguage('config/app.yaml')).toBe('yaml');
    expect(inferCodeEditorLanguage('/etc/config.yml')).toBe('yaml');
    expect(inferCodeEditorLanguage('CONFIG.YAML')).toBe('yaml');
    expect(inferCodeEditorLanguage('payload', 'application/yaml')).toBe('yaml');
    expect(inferCodeEditorLanguage('payload', 'text/x-yaml; charset=utf-8')).toBe('yaml');
  });

  it('detects JSON from path or content type', () => {
    expect(inferCodeEditorLanguage('data/settings.json')).toBe('json');
    expect(inferCodeEditorLanguage('payload', 'application/json')).toBe('json');
    expect(inferCodeEditorLanguage('payload', 'application/problem+json')).toBe('json');
  });

  it('detects shell scripts from path or content type', () => {
    expect(inferCodeEditorLanguage('scripts/run.sh')).toBe('shell');
    expect(inferCodeEditorLanguage('deploy.bash')).toBe('shell');
    expect(inferCodeEditorLanguage('init.zsh')).toBe('shell');
    expect(inferCodeEditorLanguage('env.fish')).toBe('shell');
    expect(inferCodeEditorLanguage('payload', 'application/x-shellscript')).toBe('shell');
  });

  it('detects Dockerfiles by full name or prefix', () => {
    expect(inferCodeEditorLanguage('Dockerfile')).toBe('dockerfile');
    expect(inferCodeEditorLanguage('deploy/Dockerfile')).toBe('dockerfile');
    expect(inferCodeEditorLanguage('dockerfile.prod')).toBe('dockerfile');
    expect(inferCodeEditorLanguage('/tmp/DOCKERFILE.DEV')).toBe('dockerfile');
  });

  it('detects nginx configs', () => {
    expect(inferCodeEditorLanguage('nginx.conf')).toBe('nginx');
    expect(inferCodeEditorLanguage('/etc/nginx/nginx.conf')).toBe('nginx');
    expect(inferCodeEditorLanguage('sites/site.nginx')).toBe('nginx');
    expect(inferCodeEditorLanguage('payload', 'text/x-nginx-conf')).toBe('nginx');
  });

  it('detects properties-style configs', () => {
    expect(inferCodeEditorLanguage('app.ini')).toBe('properties');
    expect(inferCodeEditorLanguage('settings.cfg')).toBe('properties');
    expect(inferCodeEditorLanguage('server.conf')).toBe('properties');
    expect(inferCodeEditorLanguage('locale.properties')).toBe('properties');
    expect(inferCodeEditorLanguage('payload', 'text/x-ini')).toBe('properties');
    expect(inferCodeEditorLanguage('payload', 'application/x-properties')).toBe('properties');
  });

  it('keeps nginx.conf as nginx, not a generic properties config', () => {
    expect(inferCodeEditorLanguage('nginx.conf', 'text/plain')).toBe('nginx');
    expect(inferCodeEditorLanguage('/etc/nginx/conf.d/default.conf')).toBe('properties');
  });

  it('falls back to plain for unknown paths and missing values', () => {
    expect(inferCodeEditorLanguage('README.md')).toBe('plain');
    expect(inferCodeEditorLanguage('notes.txt')).toBe('plain');
    expect(inferCodeEditorLanguage('')).toBe('plain');
    expect(inferCodeEditorLanguage('payload', 'text/plain')).toBe('plain');
    expect(inferCodeEditorLanguage('   ', '')).toBe('plain');
  });

  it('trims the path before reading its basename', () => {
    expect(inferCodeEditorLanguage('  deploy/app.yaml  ')).toBe('yaml');
    expect(inferCodeEditorLanguage('  Dockerfile  ')).toBe('dockerfile');
  });
});

describe('codeEditorLanguageExtension', () => {
  const languages: CodeEditorLanguage[] = ['plain', 'yaml', 'json', 'shell', 'nginx', 'properties', 'dockerfile'];

  it('builds an extension for every supported language without throwing', () => {
    for (const language of languages) {
      expect(() => codeEditorLanguageExtension(language)).not.toThrow();
    }
  });

  it('returns no extension for plain text and a non-empty extension otherwise', () => {
    expect(codeEditorLanguageExtension('plain')).toEqual([]);
    for (const language of languages.filter((item) => item !== 'plain')) {
      const extension = codeEditorLanguageExtension(language);
      expect(extension).not.toEqual([]);
      expect(extension).toBeTruthy();
    }
  });
});
