# mcp-oracle

MCP somente leitura para o Oracle 10g (JDBC via helper Java, pois o driver Thin do Node não suporta 10g).

- Config: copie `.env.example` para `.env` (gitignored) e preencha. `ORACLE_JDBC_JAR` aponta para o ojdbc8 (ex.: `~/.m2`).
- Ferramentas: `consultar_oracle` (só SELECT/WITH, máx. 200 linhas), `listar_tabelas`, `descrever_tabela`.
- Proteções: validação de SELECT + conexão JDBC `readOnly`.
- Requer Java no PATH. Registrado em `.mcp.json` como `oracle` (reinicie a sessão para carregar).
