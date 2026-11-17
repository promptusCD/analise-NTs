import path from 'node:path';

const IMAGE_MIME_BY_EXTENSION = new Map([
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.gif', 'image/gif'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
]);

const TEXT_EXTENSIONS = new Set([
  '.csv',
  '.ini',
  '.js',
  '.json',
  '.log',
  '.md',
  '.sql',
  '.txt',
  '.xml',
  '.yaml',
  '.yml',
]);

export function normalizeContentType(contentType) {
  return contentType?.split(';', 1)[0].trim().toLowerCase() || '';
}

export function getImageMimeType(attachment, responseContentType = '') {
  const candidates = [attachment?.content_type, responseContentType]
    .map(normalizeContentType)
    .filter(Boolean);
  const imageMimeType = candidates.find((contentType) =>
    contentType.startsWith('image/'),
  );

  if (imageMimeType) return imageMimeType;

  return IMAGE_MIME_BY_EXTENSION.get(
    path.extname(attachment?.filename || '').toLowerCase(),
  );
}

export function isTextAttachment(attachment) {
  const contentType = normalizeContentType(attachment?.content_type);
  const textTypes = [
    'text/',
    'application/json',
    'application/xml',
    'application/csv',
    'application/x-yaml',
    'application/javascript',
    'application/x-shellscript',
  ];

  if (textTypes.some((type) => contentType.startsWith(type))) return true;

  return TEXT_EXTENSIONS.has(
    path.extname(attachment?.filename || '').toLowerCase(),
  );
}

export function resolveAttachmentUrl(redmineUrl, contentUrl) {
  if (!contentUrl) throw new Error('Anexo sem URL para download.');
  return new URL(contentUrl, `${redmineUrl.replace(/\/+$/, '')}/`).toString();
}
