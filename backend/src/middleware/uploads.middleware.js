/**
 * Authenticated /uploads serving.
 *
 * Access tokens are accepted only from the Authorization header. Query-string
 * tokens are deliberately ignored so tokens never appear in browser history,
 * referrers, proxy logs, or analytics.
 */

const fs = require('fs');
const path = require('path');
const {
  resolveDocumentForRequest,
  DocumentAccessError,
} = require('../services/documentAsset.service');

async function serveDocumentAsset(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  try {
    const { asset, absolutePath } = await resolveDocumentForRequest(req.user, req.originalUrl);

    const stat = await fs.promises.stat(absolutePath);
    if (!stat.isFile()) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    // Uploaded documents may contain user-controlled pixels but must never
    // execute as HTML in the portal origin.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    // Only preview formats that cannot execute active content inline.
    const extension = path.extname(asset.storagePath).toLowerCase();
    const previewable = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.pdf']);
    const disposition = previewable.has(extension) ? 'inline' : 'attachment';
    const safeName = path.basename(asset.storagePath).replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);

    return res.sendFile(absolutePath, { etag: false, lastModified: false });
  } catch (error) {
    if (error instanceof DocumentAccessError) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    return next(error);
  }
}

module.exports = { serveDocumentAsset };
