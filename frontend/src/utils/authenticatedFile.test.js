import { afterEach, describe, expect, it } from 'vitest';
import { authenticatedFileUrl, getAccessToken, isLocalUpload } from './authenticatedFile';

describe('authenticated upload URLs', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('returns an empty string when no path is supplied', () => {
    expect(authenticatedFileUrl('')).toBe('');
    expect(authenticatedFileUrl(null)).toBe('');
  });

  it('never appends the access token to an upload URL', () => {
    localStorage.setItem('accessToken', 'local-token');
    sessionStorage.setItem('accessToken', 'session token/+');
    expect(getAccessToken()).toBe('session token/+');
    const url = authenticatedFileUrl('/uploads/students/photo.png', 'https://portal.example');
    expect(url).toBe('https://portal.example/uploads/students/photo.png');
    expect(url).not.toContain('token=');
  });

  it('preserves existing query parameters without adding a token', () => {
    localStorage.setItem('accessToken', 'abc123');
    const url = authenticatedFileUrl('/uploads/admissions/file.pdf?v=2', 'https://portal.example');
    expect(url).toBe('https://portal.example/uploads/admissions/file.pdf?v=2');
    expect(url).not.toContain('token=');
  });

  it('does not modify absolute external URLs', () => {
    localStorage.setItem('accessToken', 'abc123');
    expect(authenticatedFileUrl('https://cdn.example/file.pdf', 'https://portal.example')).toBe(
      'https://cdn.example/file.pdf',
    );
  });

  it('recognizes only same-origin upload paths as authenticated files', () => {
    expect(isLocalUpload('/uploads/receipts/proof.jpg')).toBe(true);
    expect(isLocalUpload('uploads/receipts/proof.jpg')).toBe(true);
    expect(isLocalUpload('https://cdn.example/file.pdf')).toBe(false);
    expect(isLocalUpload('')).toBe(false);
  });
});
