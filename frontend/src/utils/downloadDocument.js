import api from '../api/axios';

function safeFilename(filename, fallback = 'NGU-document.html') {
  const cleaned = String(filename || fallback)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

async function readErrorMessage(error) {
  const data = error?.response?.data;
  if (data && typeof data === 'object' && !(data instanceof Blob)) {
    return data.message || 'Document download failed. Please try again.';
  }
  if (data instanceof Blob) {
    try {
      const text = await data.text();
      const parsed = JSON.parse(text);
      return parsed.message || 'Document download failed. Please try again.';
    } catch {
      return 'Document download failed. Please try again.';
    }
  }
  return error?.message || 'Document download failed. Please try again.';
}

/**
 * Download an authenticated backend-generated document as a file.
 * The backend returns printable HTML; browsers can print/save it as PDF.
 */
export default async function downloadDocument(url, filename) {
  const response = await api.get(url, { responseType: 'blob' });
  const blob = response.data instanceof Blob
    ? response.data
    : new Blob([response.data], { type: 'text/html;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = safeFilename(filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return blob;
}

export { readErrorMessage, safeFilename };
