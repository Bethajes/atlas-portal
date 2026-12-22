import { useEffect, useState } from 'react';
import api from '../api/axios';
import { API_ORIGIN } from '../config/api';

const isLocalUpload = (value) =>
  typeof value === 'string' && (value.startsWith('/uploads/') || value.startsWith('uploads/'));

/**
 * Render an uploaded image using an authenticated blob request.
 *
 * Browsers cannot attach an Authorization header to <img>, and this app no
 * longer accepts access tokens in query strings. The component therefore
 * downloads the image through axios and displays a short-lived object URL.
 */
export default function AuthenticatedImage({ src, alt = '', className = '', fallback = null }) {
  const [state, setState] = useState({ src: null, objectUrl: '', failed: false });

  useEffect(() => {
    let cancelled = false;
    let createdUrl = '';

    if (!src || !isLocalUpload(src)) return undefined;

    api.get(src, { responseType: 'blob', baseURL: API_ORIGIN })
      .then((response) => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(response.data);
        setState({ src, objectUrl: createdUrl, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ src, objectUrl: '', failed: true });
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src]);

  if (!src) return fallback;
  if (!isLocalUpload(src)) return <img src={src} alt={alt} className={className} />;

  const current = state.src === src ? state : { objectUrl: '', failed: false };
  if (current.failed) return fallback;
  if (!current.objectUrl) return <span className={className} aria-hidden="true" />;

  return (
    <img
      src={current.objectUrl}
      alt={alt}
      className={className}
      onError={() => {
        URL.revokeObjectURL(current.objectUrl);
        setState({ src, objectUrl: '', failed: true });
      }}
    />
  );
}
