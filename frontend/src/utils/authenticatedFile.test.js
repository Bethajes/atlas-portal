import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticatedFileUrl, getAccessToken } from './authenticatedFile';

describe('authenticated upload URLs', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('returns an empty string when no path is supplied', () => {
    expect(authenticatedFileUrl('')).toBe('');
    expect(authenticatedFileUrl(null)).toBe('');
  });

  it('prefers the session access token and URL-encodes it', () => {
    localStorage.setItem('accessToken', 'local-token');
    sessionStorage.setItem('accessToken', 'session token/+');
    expect(getAccessToken()).toBe('session token/+');
    expect(authenticatedFileUrl('/uploads/students/photo.png', 'https://portal.example')).toBe(
      'https://portal.example/uploads/students/photo.png?token=session%20token%2F%2B',
    );
  });

  it('appends the token to paths that already have query parameters', () => {
    localStorage.setItem('accessToken', 'abc123');
    expect(authenticatedFileUrl('/uploads/admissions/file.pdf?v=2', 'https://portal.example')).toBe(
      'https://portal.example/uploads/admissions/file.pdf?v=2&token=abc123',
    );
  });

  it('does not modify absolute external URLs', () => {
    localStorage.setItem('accessToken', 'abc123');
    expect(authenticatedFileUrl('https://cdn.example/file.pdf', 'https://portal.example')).toBe(
      'https://cdn.example/file.pdf',
    );
  });
});
