import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { DEFAULT_IMAGE_PROMPT, descreverImagem } from './vision.js';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function jsonResponse(body, { status = 200, statusText = 'OK' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => JSON.stringify(body),
  };
}

function withFetch(impl, fn) {
  const original = process.env.OPENCODE_API_KEY;
  process.env.OPENCODE_API_KEY = 'test-key';
  mock.method(globalThis, 'fetch', impl);
  return Promise.resolve(fn()).finally(() => {
    globalThis.fetch.mock.restore();
    if (original === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = original;
  });
}

test('envia imagem como data URL e devolve o conteúdo textual', async () => {
  let captured;
  await withFetch(
    async (url, opts) => {
      captured = { url, opts };
      return jsonResponse({ choices: [{ message: { content: 'Tela de login' } }] });
    },
    async () => {
      const out = await descreverImagem(PNG, 'image/png', 'O que aparece?');
      assert.equal(out, 'Tela de login');
    },
  );

  assert.equal(captured.url, 'https://opencode.ai/zen/v1/chat/completions');
  assert.equal(captured.opts.method, 'POST');
  assert.equal(captured.opts.headers.Authorization, 'Bearer test-key');
  assert.ok(captured.opts.signal, 'deve enviar um AbortSignal');

  const body = JSON.parse(captured.opts.body);
  assert.equal(body.model, 'mimo-v2.5-free');
  assert.equal(body.messages[0].content[0].text, 'O que aparece?');
  assert.equal(body.messages[0].content[1].type, 'image_url');
  assert.equal(
    body.messages[0].content[1].image_url.url,
    `data:image/png;base64,${PNG.toString('base64')}`,
  );
});

test('usa o prompt padrão quando pergunta não é informada', async () => {
  let texto;
  await withFetch(
    async (_url, opts) => {
      texto = JSON.parse(opts.body).messages[0].content[0].text;
      return jsonResponse({ choices: [{ message: { content: 'ok' } }] });
    },
    () => descreverImagem(PNG, 'image/png'),
  );

  assert.equal(texto, DEFAULT_IMAGE_PROMPT);
});

test('respeita VISION_BASE_URL e VISION_MODEL do ambiente', async () => {
  const env = { base: process.env.VISION_BASE_URL, model: process.env.VISION_MODEL };
  process.env.VISION_BASE_URL = 'https://api.exemplo.test/v1/';
  process.env.VISION_MODEL = 'meu-modelo';

  let captured;
  await withFetch(
    async (url, opts) => {
      captured = { url, opts };
      return jsonResponse({ choices: [{ message: { content: 'ok' } }] });
    },
    () => descreverImagem(PNG, 'image/png'),
  );

  assert.equal(captured.url, 'https://api.exemplo.test/v1/chat/completions');
  assert.equal(JSON.parse(captured.opts.body).model, 'meu-modelo');

  if (env.base === undefined) delete process.env.VISION_BASE_URL;
  else process.env.VISION_BASE_URL = env.base;
  if (env.model === undefined) delete process.env.VISION_MODEL;
  else process.env.VISION_MODEL = env.model;
});

test('repete uma vez em erro 5xx e devolve a segunda resposta', async () => {
  let calls = 0;
  const out = await withFetch(
    async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ error: 'boom' }, { status: 503, statusText: 'Service Unavailable' });
      return jsonResponse({ choices: [{ message: { content: 'descreveu' } }] });
    },
    () => descreverImagem(PNG, 'image/png'),
  );

  assert.equal(calls, 2);
  assert.equal(out, 'descreveu');
});

test('não repete em erro 4xx e propaga a mensagem', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      return jsonResponse({ error: 'chave invalida' }, { status: 401, statusText: 'Unauthorized' });
    },
    async () => {
      await assert.rejects(
        () => descreverImagem(PNG, 'image/png'),
        /Vision API error 401.*chave invalida/,
      );
    },
  );

  assert.equal(calls, 1);
});

test('erro útil quando a resposta não tem choices[0].message.content', async () => {
  await withFetch(
    async () => jsonResponse({ choices: [] }),
    async () => {
      await assert.rejects(
        () => descreverImagem(PNG, 'image/png'),
        /sem choices\[0\]\.message\.content \(HTTP 200/,
      );
    },
  );
});

test('falha com mensagem clara quando OPENCODE_API_KEY não está definida', async () => {
  const original = process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_API_KEY;

  await assert.rejects(
    () => descreverImagem(PNG, 'image/png'),
    /OPENCODE_API_KEY não configurada/,
  );

  if (original !== undefined) process.env.OPENCODE_API_KEY = original;
});
