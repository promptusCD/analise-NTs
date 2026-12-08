import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import dotenv from 'dotenv';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('./.env', import.meta.url)) });

const { ORACLE_HOST, ORACLE_PORT = '1521', ORACLE_SID, ORACLE_USER, ORACLE_PASSWORD, ORACLE_JDBC_JAR } = process.env;
if (!ORACLE_HOST || !ORACLE_SID || !ORACLE_USER || !ORACLE_PASSWORD || !ORACLE_JDBC_JAR) {
  console.error('Faltam variáveis no mcp-oracle/.env (veja .env.example)');
  process.exit(1);
}

const MAX_LINHAS = 200;
const QUERY_JAVA = fileURLToPath(new URL('./java/Query.java', import.meta.url));
// Oracle 10g: o driver Thin do Node não suporta; usamos JDBC (ojdbc8) via helper Java.

// Defesa em duas camadas: só SELECT/WITH aqui + transação READ ONLY no banco.
function validarSelect(sql) {
  const limpo = sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(limpo)) throw new Error('Somente SELECT/WITH é permitido.');
  if (limpo.includes(';')) throw new Error('Apenas um comando por chamada.');
  return limpo;
}

function executar(sql, binds = {}, maxLinhas = MAX_LINHAS) {
  // Binds simples (:nome) viram literais escapados, pois o helper só recebe SQL puro.
  const final = sql.replace(/:(\w+)/g, (m, k) => (k in binds ? `'${String(binds[k]).replace(/'/g, "''")}'` : m));
  return new Promise((resolve, reject) => {
    const p = execFile('java', ['-cp', ORACLE_JDBC_JAR, QUERY_JAVA,
      `jdbc:oracle:thin:@${ORACLE_HOST}:${ORACLE_PORT}:${ORACLE_SID}`, String(maxLinhas)],
      { env: process.env, maxBuffer: 20 * 1024 * 1024, timeout: 60000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(String(stderr || err.message).slice(0, 400)));
        resolve(JSON.parse(stdout));
      });
    p.stdin.end(final);
  });
}

const texto = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });

const TOOLS = [
  {
    name: 'consultar_oracle',
    description: `Executa um SELECT (somente leitura) no Oracle e retorna até ${MAX_LINHAS} linhas. Use FETCH FIRST n ROWS ONLY para limitar.`,
    inputSchema: { type: 'object', properties: { sql: { type: 'string', description: 'Comando SELECT ou WITH' } }, required: ['sql'] },
  },
  {
    name: 'listar_tabelas',
    description: 'Lista tabelas/views visíveis ao usuário, com filtro opcional por nome (LIKE, sem diferenciar maiúsculas).',
    inputSchema: { type: 'object', properties: { filtro: { type: 'string', description: 'Ex.: CTE ou %MDF%' } } },
  },
  {
    name: 'descrever_tabela',
    description: 'Lista colunas (tipo, tamanho, nulável) de uma tabela/view.',
    inputSchema: { type: 'object', properties: { tabela: { type: 'string' }, owner: { type: 'string', description: 'Opcional; padrão = usuário da conexão' } }, required: ['tabela'] },
  },
];

const server = new Server({ name: 'mcp-oracle', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    if (name === 'consultar_oracle') return texto(await executar(validarSelect(args.sql)));
    if (name === 'listar_tabelas') {
      const filtro = args.filtro ? (args.filtro.includes('%') ? args.filtro : `%${args.filtro}%`) : '%';
      return texto(await executar(
        `SELECT object_name, object_type FROM user_objects WHERE object_type IN ('TABLE','VIEW') AND UPPER(object_name) LIKE UPPER(:f) ORDER BY object_name`,
        { f: filtro }, 500));
    }
    if (name === 'descrever_tabela') {
      const owner = (args.owner || ORACLE_USER).toUpperCase();
      const rows = await executar(
        `SELECT column_name, data_type, data_length, data_precision, data_scale, nullable FROM all_tab_columns WHERE owner = :o AND table_name = UPPER(:t) ORDER BY column_id`,
        { o: owner, t: args.tabela }, 1000);
      return texto(rows.length ? rows : `Tabela ${owner}.${args.tabela} não encontrada.`);
    }
    throw new Error(`Ferramenta desconhecida: ${name}`);
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: `Erro: ${e.message}` }] };
  }
});

await server.connect(new StdioServerTransport());
