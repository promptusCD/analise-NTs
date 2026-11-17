import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import dotenv from 'dotenv';
import fetch from 'node-fetch';
import {
  getImageMimeType,
  isTextAttachment,
  normalizeContentType,
  resolveAttachmentUrl,
} from './attachment-utils.js';
import { descreverImagem } from './vision.js';

dotenv.config();

const REDMINE_URL = process.env.REDMINE_URL?.replace(/\/+$/, '');
const REDMINE_API_KEY = process.env.REDMINE_API_KEY;
const MAX_ANEXO_BYTES = 5 * 1024 * 1024;
const MAX_IMAGENS_POR_CHAMADA = 5;

if (!REDMINE_URL || !REDMINE_API_KEY) {
  console.error('Missing REDMINE_URL or REDMINE_API_KEY in .env');
  process.exit(1);
}

const INSTRUCTIONS = `Quando o usuário pedir para ver/analisar uma tarefa do Redmine (ex: "veja a tarefa 12345"), use a ferramenta buscar_tarefa e depois:
1. Leia toda a descrição e todos os comentários. Examine visualmente cada bloco de imagem retornado, correlacione-o pelo nome do arquivo com as referências na descrição e nos comentários e descreva as evidências visuais relevantes. Não trate apenas a lista ou o nome dos anexos como se fosse o conteúdo da imagem.
2. Se a tarefa referenciar um sistema/módulo conhecido, procure no código-fonte os pontos prováveis de alteração.
3. Apresente um plano de ação neste formato e PARE, sem executar nada:

## Tarefa #<id> — <assunto>
**Entendimento do problema**
**Evidências analisadas**
**Plano de ação proposto**
**Arquivos/sistemas prováveis de impacto**
**Riscos ou pontos de atenção**
**Perguntas em aberto** (se houver)

4. Nunca altere código, comente na tarefa ou mude status no Redmine sem aprovação explícita do usuário ("aprovado", "pode seguir" ou equivalente).
5. Se o plano for reprovado ou ajustado, refaça e apresente de novo antes de agir.
6. Nunca altere nada no Redmine, seja status, descrição, anexos ou comentários.`;

// --- Redmine API helpers ---

function redmineHeaders({ json = false } = {}) {
  return {
    'X-Redmine-API-Key': REDMINE_API_KEY,
    ...(json ? { Accept: 'application/json' } : {}),
  };
}

async function redmineGet(path) {
  const url = `${REDMINE_URL}${path}`;
  const res = await fetch(url, { headers: redmineHeaders({ json: true }) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Redmine API error ${res.status}: ${res.statusText} — ${body}`,
    );
  }
  return res;
}

async function fetchBinary(url) {
  const resolvedUrl = resolveAttachmentUrl(REDMINE_URL, url);
  const res = await fetch(resolvedUrl, { headers: redmineHeaders() });
  if (!res.ok) throw new Error(`Failed to download attachment: ${res.status}`);
  return res;
}

// --- Tool Handler: buscar_tarefa ---

function formatDate(dateStr) {
  if (!dateStr) return 'N/A';
  return new Date(dateStr).toLocaleString('pt-BR', {
    timeZone: 'America/Fortaleza',
  });
}

function formatUser(user) {
  if (!user) return 'N/A';
  return `${user.name} (ID: ${user.id})`;
}

function formatCustomFields(fields) {
  if (!fields || fields.length === 0) return 'Nenhum.';
  return fields.map((f) => `  - ${f.name}: ${f.value ?? 'N/A'}`).join('\n');
}

function formatJournals(journals) {
  if (!journals || journals.length === 0) return 'Nenhum comentário.';
  const sorted = [...journals].sort(
    (a, b) => new Date(a.created_on) - new Date(b.created_on),
  );
  return sorted
    .map((j, i) => {
      const parts = [
        `--- Comentário #${i + 1} — ${formatDate(j.created_on)} por ${formatUser(j.user)}`,
        j.notes || '(sem texto)',
      ];
      if (j.details && j.details.length > 0) {
        parts.push('Alterações:');
        j.details.forEach((d) => {
          parts.push(
            `  - ${d.property}: "${d.old_value ?? ''}" → "${d.new_value ?? ''}"`,
          );
        });
      }
      return parts.join('\n');
    })
    .join('\n\n');
}

async function handleBuscarTarefa(issueId) {
  try {
    const res = await redmineGet(
      `/issues/${issueId}.json?include=journals,attachments,children`,
    );
    const data = await res.json();
    const issue = data.issue;

    if (!issue) {
      return {
        content: [{ type: 'text', text: `Tarefa #${issueId} não encontrada.` }],
        isError: true,
      };
    }

    const lines = [
      `# Tarefa #${issue.id} — ${issue.subject}`,
      '',
      `**Projeto:** ${issue.project?.name ?? 'N/A'} (ID: ${issue.project?.id ?? 'N/A'})`,
      `**Tracker:** ${issue.tracker?.name ?? 'N/A'}`,
      `**Status:** ${issue.status?.name ?? 'N/A'}`,
      `**Prioridade:** ${issue.priority?.name ?? 'N/A'}`,
      `**Autor:** ${formatUser(issue.author)}`,
      `**Responsável:** ${formatUser(issue.assigned_to)}`,
      `**Criado em:** ${formatDate(issue.created_on)}`,
      `**Atualizado em:** ${formatDate(issue.updated_on)}`,
      '',
      '## Descrição',
      issue.description || '(sem descrição)',
      '',
      '## Campos Customizados',
      formatCustomFields(issue.custom_fields),
      '',
    ];

    // Children
    if (issue.children && issue.children.length > 0) {
      lines.push('## Sub-tarefas');
      issue.children.forEach((c) => {
        lines.push(`  - #${c.id} — ${c.subject} [${c.status?.name ?? '?'}]`);
      });
      lines.push('');
    }

    // Journals / Comentários
    lines.push('## Comentários / Histórico');
    lines.push(formatJournals(issue.journals));
    lines.push('');

    // Attachments
    if (issue.attachments && issue.attachments.length > 0) {
      lines.push(`## Anexos (${issue.attachments.length})`);
      lines.push('');
      issue.attachments.forEach((att) => {
        const tamanho = (att.filesize / 1024).toFixed(1);
        lines.push(
          `- ID: ${att.id} | ${att.filename} (${att.content_type}, ${tamanho} KB)`,
        );
      });
      lines.push('');

      const contentBlocks = [{ type: 'text', text: lines.join('\n') }];

      for (const att of issue.attachments) {
        const imageMimeType = getImageMimeType(att);
        const isText = isTextAttachment(att);

        if (imageMimeType) {
          try {
            const imgRes = await fetchBinary(att.content_url);
            const resolvedMimeType = getImageMimeType(
              att,
              imgRes.headers.get('content-type'),
            );
            if (!resolvedMimeType) {
              throw new Error('o conteúdo baixado não foi reconhecido como imagem');
            }
            const arrayBuffer = await imgRes.arrayBuffer();
            const base64 = Buffer.from(arrayBuffer).toString('base64');
            contentBlocks.push({
              type: 'text',
              text: `### Imagem: ${att.filename}\nTipo: ${resolvedMimeType} | Tamanho: ${(att.filesize / 1024).toFixed(1)} KB\nO próximo bloco contém o conteúdo visual deste arquivo. Examine-o e correlacione-o com as referências a \`${att.filename}\` na tarefa.`,
            });
            contentBlocks.push({
              type: 'image',
              data: base64,
              mimeType: resolvedMimeType,
            });
          } catch (err) {
            contentBlocks.push({
              type: 'text',
              text: `### Imagem: ${att.filename} — ERRO ao baixar: ${err.message}`,
            });
          }
        } else if (isText) {
          try {
            const txtRes = await fetchBinary(att.content_url);
            const text = await txtRes.text();
            contentBlocks.push({
              type: 'text',
              text: `### 📄 ${att.filename} (${att.content_type}, ${(att.filesize / 1024).toFixed(1)} KB)\n\`\`\`\n${text}\n\`\`\``,
            });
          } catch (err) {
            contentBlocks.push({
              type: 'text',
              text: `### 📄 ${att.filename} — ERRO ao baixar: ${err.message}`,
            });
          }
        } else {
          contentBlocks.push({
            type: 'text',
            text: `### 📎 ${att.filename} (${att.content_type}, ${(att.filesize / 1024).toFixed(1)} KB) — tipo binário, não exibido.`,
          });
        }
      }

      return { content: contentBlocks };
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  } catch (err) {
    const msg = err.message?.includes('Redmine API error')
      ? err.message
      : `Erro de rede/autenticação: ${err.message}`;
    return { content: [{ type: 'text', text: msg }], isError: true };
  }
}

// --- Tool Handler: descrever_anexo_redmine ---

function formatTamanho(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function descreverAnexo(anexo, pergunta) {
  const filesize = Number(anexo.filesize);

  if (Number.isFinite(filesize) && filesize > MAX_ANEXO_BYTES) {
    return `Ignorado: o arquivo tem ${formatTamanho(filesize)} e o limite é 5 MB.`;
  }

  const res = await fetchBinary(anexo.content_url);
  const mimeType = getImageMimeType(anexo, res.headers.get('content-type'));
  if (!mimeType) {
    return 'Ignorado: o conteúdo baixado não foi reconhecido como imagem.';
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_ANEXO_BYTES) {
    return `Ignorado: o arquivo baixado tem ${formatTamanho(buffer.length)} e o limite é 5 MB.`;
  }

  return descreverImagem(buffer, mimeType, pergunta);
}

async function handleDescreverAnexo(issueId, attachmentId, pergunta) {
  try {
    const res = await redmineGet(`/issues/${issueId}.json?include=attachments`);
    const issue = (await res.json())?.issue;

    if (!issue) {
      return {
        content: [{ type: 'text', text: `Tarefa #${issueId} não encontrada.` }],
        isError: true,
      };
    }

    const anexos = issue.attachments ?? [];

    if (attachmentId !== undefined && attachmentId !== null) {
      const anexo = anexos.find((a) => Number(a.id) === Number(attachmentId));
      if (!anexo) {
        return {
          content: [
            {
              type: 'text',
              text: `Anexo ${attachmentId} não encontrado na tarefa #${issueId}. Anexos disponíveis: ${anexos.length ? anexos.map((a) => `${a.id} (${a.filename})`).join(', ') : 'nenhum'}.`,
            },
          ],
          isError: true,
        };
      }

      if (!getImageMimeType(anexo)) {
        return {
          content: [
            {
              type: 'text',
              text: `Anexo "${anexo.filename}" (id ${anexo.id}) não é uma imagem — content_type "${anexo.content_type}". Ignorado.`,
            },
          ],
        };
      }

      console.error(
        `mcp-redmine: descrevendo ${anexo.filename} da tarefa #${issueId} ...`,
      );
      const descricao = await descreverAnexo(anexo, pergunta);
      return {
        content: [
          { type: 'text', text: `## ${anexo.filename} (anexo ${anexo.id} da tarefa #${issueId})` },
          { type: 'text', text: descricao },
        ],
      };
    }

    const imagens = anexos.filter((a) => getImageMimeType(a));
    const ignorados = anexos.filter((a) => !getImageMimeType(a));

    if (imagens.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: `A tarefa #${issueId} não possui anexos de imagem. ${ignorados.length ? `Anexos ignorados: ${ignorados.map((a) => `"${a.filename}" (${a.content_type})`).join(', ')}.` : ''}`,
          },
        ],
      };
    }

    const selecionadas = imagens.slice(0, MAX_IMAGENS_POR_CHAMADA);
    const restantes = imagens.length - selecionadas.length;
    const blocos = [
      {
        type: 'text',
        text: `## Imagens da tarefa #${issueId} — ${selecionadas.length} de ${imagens.length} descrevida(s).`,
      },
    ];

    for (const anexo of selecionadas) {
      blocos.push({ type: 'text', text: `### ${anexo.filename} (anexo ${anexo.id})` });
      console.error(
        `mcp-redmine: descrevendo ${anexo.filename} da tarefa #${issueId} ...`,
      );
      try {
        blocos.push({ type: 'text', text: await descreverAnexo(anexo, pergunta) });
      } catch (err) {
        blocos.push({ type: 'text', text: `ERRO ao descrever: ${err.message}` });
      }
    }

    const avisos = [];
    if (restantes > 0) {
      avisos.push(
        `${restantes} imagem(ns) além do limite de ${MAX_IMAGENS_POR_CHAMADA} por chamada não foram processadas. Chame novamente com attachment_id para as demais.`,
      );
    }
    if (ignorados.length > 0) {
      avisos.push(
        `Anexos não-imagem ignorados: ${ignorados.map((a) => `"${a.filename}" (${a.content_type})`).join(', ')}.`,
      );
    }
    if (avisos.length > 0) blocos.push({ type: 'text', text: avisos.join('\n') });

    return { content: blocos };
  } catch (err) {
    const msg =
      err.message?.includes('Redmine API error') || err.message?.startsWith('Vision API')
        ? err.message
        : `Erro de rede/autenticação: ${err.message}`;
    return { content: [{ type: 'text', text: msg }], isError: true };
  }
}

// --- MCP Server ---

const server = new Server(
  { name: 'mcp-redmine', version: '1.0.0' },
  { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'buscar_tarefa',
      description:
        'Busca uma tarefa (issue) no Redmine por ID, retornando assunto, descrição, status, tracker, projeto, prioridade, autor, responsável, campos customizados, todos os comentários/journals em ordem cronológica e anexos. Cada imagem é retornada como um bloco visual identificado pelo nome do arquivo e deve ser efetivamente examinada e interpretada; textos são retornados inline e outros binários como metadados.',
      inputSchema: {
        type: 'object',
        properties: {
          issue_id: {
            type: 'number',
            description: 'ID numérico da tarefa (issue) no Redmine',
          },
        },
        required: ['issue_id'],
      },
    },
    {
      name: 'descrever_anexo_redmine',
      description:
        'Descreve em TEXTO uma imagem (print/screenshot) anexada a uma tarefa do Redmine, usando um modelo com visão. Chame SEMPRE que uma tarefa tiver anexos de imagem relevantes: prints de tela, mensagens de erro, stack traces, evidências visuais — o texto dessa chamada não basta para entendê-las. Retorna uma descrição textual por anexo (transcreve textos visíveis e aponta o que parece estar errado), NÃO a imagem em si. Se attachment_id for omitido, descreve até 5 imagens da tarefa; para as demais, repita a chamada com attachment_id. Use "pergunta" para focar em algo específico (ex.: "qual mensagem de erro aparece?"). Requer OPENCODE_API_KEY configurada e ignora anexos que não sejam imagem ou excedam 5 MB.',
      inputSchema: {
        type: 'object',
        properties: {
          issue_id: {
            type: 'number',
            description: 'ID numérico da tarefa (issue) no Redmine',
          },
          attachment_id: {
            type: 'number',
            description:
              'ID do anexo a descrever (veja a lista em "Anexos" retornada por buscar_tarefa). Opcional: se omitido, descreve até 5 imagens da tarefa.',
          },
          pergunta: {
            type: 'string',
            description:
              'Pergunta ou instrução específica sobre a imagem. Opcional: sem ela, o modelo gera uma descrição detalhada e transcreve os textos visíveis.',
          },
        },
        required: ['issue_id'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'buscar_tarefa':
        return await handleBuscarTarefa(args.issue_id);
      case 'descrever_anexo_redmine':
        return await handleDescreverAnexo(
          args.issue_id,
          args.attachment_id,
          args.pergunta,
        );
      default:
        return {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Unexpected error: ${err.message}` }],
      isError: true,
    };
  }
});

// --- Startup ---

async function main() {
  console.error(`mcp-redmine: connecting to ${REDMINE_URL} ...`);
  try {
    const res = await fetch(`${REDMINE_URL}/users/current.json`, {
      headers: redmineHeaders({ json: true }),
    });
    if (res.ok) {
      const data = await res.json();
      console.error(
        `✓ Redmine connection OK — autenticado como: ${data.user?.name ?? 'desconhecido'}`,
      );
    } else {
      console.error(
        `✗ Redmine auth FAILED: HTTP ${res.status} — verifique REDMINE_URL e REDMINE_API_KEY`,
      );
    }
  } catch (err) {
    console.error(`✗ Redmine connection FAILED: ${err.message}`);
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
