const DEFAULT_BASE_URL = 'https://opencode.ai/zen/v1';
const DEFAULT_MODEL = 'mimo-v2.5-free';
const VISION_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 2;
const MAX_BODY_SUMMARY = 500;

export const DEFAULT_IMAGE_PROMPT =
  'Você está analisando um anexo de uma tarefa de um sistema de gestão de projetos (Redmine). ' +
  'Descreva a imagem em detalhes. Transcreva fielmente qualquer texto visível, principalmente ' +
  'mensagens de erro, stack traces, códigos, campos e valores de telas. Se for uma tela de ' +
  'sistema, descreva qual tela é e o que parece estar errado. Não invente nada que não esteja ' +
  'visível.';

function visionConfig() {
  return {
    baseUrl: (process.env.VISION_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    apiKey: process.env.OPENCODE_API_KEY,
    model: process.env.VISION_MODEL || DEFAULT_MODEL,
  };
}

function summarizeBody(text) {
  const clean = (text || '').trim();
  if (clean.length <= MAX_BODY_SUMMARY) return clean;
  return `${clean.slice(0, MAX_BODY_SUMMARY)}…`;
}

function buildPayload({ buffer, mime, pergunta, model }) {
  return {
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: pergunta || DEFAULT_IMAGE_PROMPT },
          {
            type: 'image_url',
            image_url: {
              url: `data:${mime};base64,${buffer.toString('base64')}`,
            },
          },
        ],
      },
    ],
  };
}

function readContent(data) {
  const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) return null;
    if (content.startsWith('[')) {
      try {
        const parts = JSON.parse(content);
        if (!Array.isArray(parts)) return null;
        return parts
          .map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
      } catch {
        return content;
      }
    }
    return content;
}

async function requestOnce({ url, apiKey, payload }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VISION_TIMEOUT_MS);

  try {
    const res = await globalThis.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const body = await res.text().catch(() => '');

    if (!res.ok) {
      const error = new Error(
        `Vision API error ${res.status}: ${res.statusText || 'sem status'} — ${summarizeBody(body)}`,
      );
      error.status = res.status;
      error.retryable = res.status >= 500;
      throw error;
    }

    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw new Error(
        `Vision API returned a non-JSON response (HTTP ${res.status}): ${summarizeBody(body)}`,
      );
    }

    const content = readContent(data);
    if (!content?.trim()) {
      throw new Error(
        `Vision API response sem choices[0].message.content (HTTP ${res.status}, model ${payload.model}): ${summarizeBody(body)}`,
      );
    }

    return content;
  } finally {
    clearTimeout(timer);
  }
}

function isRetryable(err) {
  if (err.retryable === true) return true;
  return err.name === 'AbortError' || err.name === 'TypeError';
}

export async function descreverImagem(buffer, mime, pergunta) {
  const { baseUrl, apiKey, model } = visionConfig();

  if (!apiKey) {
    throw new Error(
      'OPENCODE_API_KEY não configurada. Defina a variável no .env para habilitar a descrição de imagens.',
    );
  }

  const url = `${baseUrl}/chat/completions`;
  const payload = buildPayload({ buffer, mime, pergunta, model });
  let lastError;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await requestOnce({ url, apiKey, payload });
    } catch (err) {
      lastError = err;
      if (attempt === MAX_ATTEMPTS || !isRetryable(err)) break;
      console.error(
        `mcp-redmine: vision falhou (tentativa ${attempt}/${MAX_ATTEMPTS}), repetindo: ${err.message}`,
      );
    }
  }

  throw lastError;
}
