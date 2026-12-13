import { API_ORIGIN } from '../config/api';

/**
 * Return the currently stored access token. Session storage wins because the
 * auth context uses it for "don't remember me" sign-ins.
 */
export function getAccessToken() {
  if (typeof window === 'undefined') return null;
  return sessionStorage.getItem('accessToken') || localStorage.getItem('accessToken');
}

/**
 * Build an authenticated URL for a file served from /uploads.
 *
 * Uploaded files are no longer public. Browsers cannot attach an
 * Authorization header to <img>, <a download>, or <iframe> requests, so the
 * backend accepts the same access token as a query parameter for GET/HEAD
 * requests only. The token is URL-encoded and never appended twice.
 */
export function authenticatedFileUrl(path, origin = API_ORIGIN) {
  if (!path) return '';
  const value = String(path);
  if (/^https?:\/\//i.test(value)) return value;

  const base = `${origin}${value.startsWith('/') ? value : `/${value}`}`;
  const token = getAccessToken();
  if (!token) return base;
  return `${base}${base.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

export default authenticatedFileUrl;
