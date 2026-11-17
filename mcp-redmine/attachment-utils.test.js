import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getImageMimeType,
  isTextAttachment,
  normalizeContentType,
  resolveAttachmentUrl,
} from './attachment-utils.js';

test('normaliza content type com charset', () => {
  assert.equal(normalizeContentType('IMAGE/PNG; charset=binary'), 'image/png');
});

test('reconhece imagem pelo MIME declarado', () => {
  assert.equal(
    getImageMimeType({ filename: 'captura.bin', content_type: 'image/webp' }),
    'image/webp',
  );
});

test('reconhece imagem pela extensão quando Redmine usa octet-stream', () => {
  assert.equal(
    getImageMimeType({ filename: 'captura.PNG', content_type: 'application/octet-stream' }),
    'image/png',
  );
});

test('reconhece anexo textual pela extensão', () => {
  assert.equal(
    isTextAttachment({ filename: 'consulta.sql', content_type: 'application/octet-stream' }),
    true,
  );
});

test('resolve URLs relativas e preserva URLs absolutas', () => {
  assert.equal(
    resolveAttachmentUrl('https://redmine.example.com/redmine', '/attachments/1/file.png'),
    'https://redmine.example.com/attachments/1/file.png',
  );
  assert.equal(
    resolveAttachmentUrl(
      'https://redmine.example.com',
      'https://files.example.com/file.png',
    ),
    'https://files.example.com/file.png',
  );
});
