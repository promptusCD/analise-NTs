import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.*;

/** Executa um SELECT (SQL via stdin) e imprime as linhas como JSON. Args: url maxLinhas. Credenciais via env. */
public class Query {
    static String esc(String s) {
        char bs = (char) 92, q = (char) 34;
        StringBuilder b = new StringBuilder().append(q);
        for (char c : s.toCharArray()) {
            if (c == q || c == bs) b.append(bs).append(c);
            else if (c == 10) b.append(bs).append((char) 110);
            else if (c == 13) b.append(bs).append((char) 114);
            else if (c == 9) b.append(bs).append((char) 116);
            else if (c < 32) b.append(bs).append((char) 117).append(String.format("%04x", (int) c));
            else b.append(c);
        }
        return b.append(q).toString();
    }

    public static void main(String[] a) throws Exception {
        String sql = new String(System.in.readAllBytes(), StandardCharsets.UTF_8);
        int max = Integer.parseInt(a[1]);
        PrintStream out = new PrintStream(System.out, false, "UTF-8");
        try (Connection c = DriverManager.getConnection(a[0], System.getenv("ORACLE_USER"), System.getenv("ORACLE_PASSWORD"))) {
            c.setReadOnly(true);
            try (Statement st = c.createStatement()) {
                st.setMaxRows(max);
                try (ResultSet r = st.executeQuery(sql)) {
                    ResultSetMetaData m = r.getMetaData();
                    int n = m.getColumnCount();
                    out.print("[");
                    int i = 0;
                    while (r.next()) {
                        out.print(i++ == 0 ? "\n" : ",\n");
                        out.print("  {");
                        for (int k = 1; k <= n; k++) {
                            if (k > 1) out.print(", ");
                            String v = r.getString(k);
                            out.print(esc(m.getColumnLabel(k)) + ": " + (v == null ? "null" : esc(v)));
                        }
                        out.print("}");
                    }
                    out.println(i == 0 ? "]" : "\n]");
                }
            }
        }
        out.flush();
    }
}
