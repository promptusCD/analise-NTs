# MCP Redmine

Servidor MCP para integração com Redmine. Expõe a ferramenta `buscar_tarefa` que consulta a API REST do Redmine e a ferramenta `descrever_anexo_redmine` que transforma anexos de imagem em descrição textual.

## Configuração

1. Copie `.env.example` para `.env`:
   ```bash
   cp .env.example .env
   ```

2. Edite `.env` com suas credenciais:
   ```
   REDMINE_URL=https://seu-redmine.example.com
   REDMINE_API_KEY=sua-chave-de-api-aqui
   OPENCODE_API_KEY=sua-chave-opencode-aqui
   VISION_MODEL=mimo-v2.5-free
   VISION_BASE_URL=https://opencode.ai/zen/v1
   ```

   Para obter sua API key: Redmine → Minha conta → Chaves de API → Gerar nova chave.

   As variáveis do bloco `VISION_*`/`OPENCODE_API_KEY` só são necessárias para `descrever_anexo_redmine`; sem elas a `buscar_tarefa` continua funcionando normalmente.

3. Instale as dependências:
   ```bash
   npm install
   ```

4. Teste o servidor:
   ```bash
   node index.js
   ```
   Deve exibir `✓ Redmine connection OK — autenticado como: Seu Nome`.
   Se exibir erro, verifique URL e API key.

## Uso via MCP

O servidor já está configurado no `opencode.jsonc`. Basta pedir ao agente para ver uma tarefa:

> "Veja a tarefa 12345"
> "Analise a tarefa #6789 do Redmine"

O agente irá:
1. Buscar a tarefa com todos os detalhes, comentários e anexos
2. Ler imagens e textos dos anexos
3. Apresentar um plano de ação estruturado (sem executar nada)

## Anexos visuais

As imagens são baixadas com autenticação e retornadas pelo MCP como blocos visuais em base64, identificados pelo nome do arquivo. A detecção considera o MIME informado pelo Redmine, o MIME da resposta de download e a extensão do arquivo, inclusive quando o servidor responde com `application/octet-stream`.

A listagem de anexos de `buscar_tarefa` inclui o `ID` de cada anexo, que é o valor a ser passado em `attachment_id`.

## descrever_anexo_redmine

Ferramenta que baixa um anexo de imagem e devolve uma **descrição em texto** gerada por um modelo com visão — ela não devolve a imagem.

| Parâmetro | Obrigatório | Descrição |
| --- | --- | --- |
| `issue_id` | sim | ID da tarefa no Redmine |
| `attachment_id` | não | Anexo a descrever. Sem ele, descreve até 5 imagens da tarefa |
| `pergunta` | não | Foco da análise. Sem ele, usa o prompt padrão (descrição detalhada + transcrição de textos visíveis) |

Comportamento:

- O download usa o `content_url` do anexo com o header `X-Redmine-API-Key`, o mesmo do restante do servidor, e tudo é mantido em memória (Buffer), sem gravar em disco.
- Anexos maiores que 5 MB são recusados com mensagem clara.
- Só entram anexos com `content_type` iniciado por `image/`; os demais são listados como ignorados, sem quebrar a chamada.
- Timeout de 60s por requisição e uma repetição em caso de erro de rede ou resposta 5xx.
- O modelo vem de `VISION_MODEL` e o endpoint de `VISION_BASE_URL`; nada é fixo no código.

Depois de alterar o servidor ou sua configuração, encerre e abra novamente o OpenCode para reiniciar o processo MCP.

## Testes

```bash
npm test
```
