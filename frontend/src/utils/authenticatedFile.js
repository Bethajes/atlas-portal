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
 * Resolve an uploaded file path to a plain same-origin URL.
 *
 * Access tokens are never appended to URLs. Uploaded files require an
 * Authorization header, so UI components must fetch them through axios (see
 * AuthenticatedImage and downloadDocument) instead of assigning this URL to
 * <img src> or <a href> directly.
 */
export function authenticatedFileUrl(path, origin = API_ORIGIN) {
  if (!path) return '';
  const value = String(path);
  if (/^https?:\/\//i.test(value)) return value;
  return `${origin}${value.startsWith('/') ? value : `/${value}`}`;
}

export function isLocalUpload(path) {
  return typeof path === 'string'
    && (path.startsWith('/uploads/') || path.startsWith('uploads/'));
}

export default authenticatedFileUrl;
