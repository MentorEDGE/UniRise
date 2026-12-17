package in.co.mentoredge.unirise.api;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.sql.DataSource;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The journal lists the indexes publish for free (2026-12-16), for confirming the indexing a faculty member reports for
 * a publication: the Scopus source list (Elsevier, updated monthly) and the Web of Science Master Journal List
 * (Clarivate). The platform operator downloads a list and loads it as CSV (saved from Excel); every institution's
 * automatic publication check then looks the paper's ISSNs up in it. Shared by all institutions (control database).
 *
 * The CSV is read by its column headings, so both lists and later layouts work: a title column, every column with
 * "ISSN" in its heading, and optionally "Active or Inactive" (Scopus) and the Scopus column naming titles
 * "discontinued ... due to quality issues".
 */
@Service
public class JournalLists {
	public static final Map<String, String> NAMES = Map.of("scopus", "Scopus", "wos", "Web of Science");
	/** A title on a list: its name there and whether the index still covers it. */
	public record Match(String title, String status) {}
	public record Loaded(String source, String name, String fileName, int titles, String loadedAt) {}

	private final JdbcClient control;
	private final TransactionTemplate tx;

	public JournalLists(@Qualifier("controlJdbc") JdbcClient control, @Qualifier("controlDataSource") DataSource ds) {
		this.control = control;
		this.tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
	}

	/** The lists loaded, with when. */
	public List<Loaded> loaded() {
		return control.sql("SELECT source, file_name, titles, loaded_at FROM journal_list ORDER BY source")
			.query((r, n) -> new Loaded(r.getString("source"), NAMES.get(r.getString("source")), r.getString("file_name"), r.getInt("titles"),
				r.getTimestamp("loaded_at").toInstant().toString())).list();
	}

	/** When each list was loaded (source → ISO time); a list that isn't here can't be checked against. */
	public Map<String, String> loadedAt() {
		Map<String, String> out = new LinkedHashMap<>();
		for (Loaded l : loaded()) out.put(l.source(), l.loadedAt());
		return out;
	}

	/** The paper's journal on a list, by any of its ISSNs (8 characters, no hyphen); null when it isn't on it. */
	public Match find(String source, List<String> issns) {
		if (issns.isEmpty()) return null;
		List<Match> m = control.sql("SELECT title, status FROM journal_list_entry WHERE source = :s AND issn IN (:i) ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'inactive' THEN 1 ELSE 2 END LIMIT 1")
			.param("s", source).param("i", issns).query((r, n) -> new Match(r.getString("title"), r.getString("status"))).list();
		return m.isEmpty() ? null : m.get(0);
	}

	/** Replaces a list with the one in the CSV. Nothing changes when the file can't be read. */
	public Loaded load(String source, String csv, String fileName) {
		if (!NAMES.containsKey(source)) throw new RuleException(HttpStatus.NOT_FOUND, "Unknown list. Use scopus or wos.");
		Parsed p = parse(csv == null ? "" : csv);
		String name = fileName == null || fileName.isBlank() ? source + ".csv" : fileName.trim();
		if (name.length() > 200) name = name.substring(0, 200);
		String file = name;
		tx.executeWithoutResult(s -> {
			control.sql("DELETE FROM journal_list WHERE source = :s").param("s", source).update(); // entries go with it
			control.sql("INSERT INTO journal_list(source, file_name, titles) VALUES (:s, :f, :t)").param("s", source).param("f", file).param("t", p.titles).update();
			control.sql("INSERT INTO journal_list_entry(source, issn, title, status) SELECT :s, x.i, x.t, x.st FROM unnest(:i, :t, :st) AS x(i, t, st)")
				.param("s", source).param("i", p.issns.toArray(String[]::new)).param("t", p.names.toArray(String[]::new)).param("st", p.statuses.toArray(String[]::new)).update();
		});
		return loaded().stream().filter(l -> l.source().equals(source)).findFirst().orElseThrow();
	}

	record Parsed(int titles, List<String> issns, List<String> names, List<String> statuses) {}

	static Parsed parse(String csv) {
		List<List<String>> rows = Csv.parse(csv);
		int h = -1;
		for (int i = 0; i < Math.min(10, rows.size()) && h < 0; i++) if (rows.get(i).stream().anyMatch(c -> c.toLowerCase().contains("issn"))) h = i;
		if (h < 0) throw invalid("No ISSN column found. The file needs its column headings, such as Source Title, Print-ISSN and E-ISSN (Scopus) or Journal title, ISSN and eISSN (Web of Science). Save the Excel sheet as CSV.");
		List<String> head = rows.get(h).stream().map(c -> c.trim().toLowerCase()).toList();
		int title = -1, status = -1, discontinued = -1;
		List<Integer> issnCols = new ArrayList<>();
		for (int c = 0; c < head.size(); c++) {
			String x = head.get(c);
			if (x.contains("issn")) issnCols.add(c);
			else if (x.contains("discontinued")) { if (discontinued < 0) discontinued = c; }
			else if (x.contains("title") && title < 0) title = c;
			else if ((x.equals("active or inactive") || x.equals("status")) && status < 0) status = c;
		}
		if (title < 0) throw invalid("No title column found (a heading such as Source Title or Journal title).");
		Map<String, String[]> byIssn = new LinkedHashMap<>();
		int titles = 0;
		for (int r = h + 1; r < rows.size(); r++) {
			List<String> row = rows.get(r);
			String name = cell(row, title);
			if (name.isEmpty()) continue;
			String st = discontinued >= 0 && !cell(row, discontinued).isEmpty() && !cell(row, discontinued).equalsIgnoreCase("no") ? "discontinued"
				: status >= 0 && cell(row, status).toLowerCase().startsWith("inactive") ? "inactive" : "active";
			boolean any = false;
			for (int c : issnCols) {
				String issn = issn(cell(row, c));
				if (issn.isEmpty()) continue;
				any = true;
				String[] had = byIssn.get(issn);
				if (had == null || rank(st) < rank(had[1])) byIssn.put(issn, new String[] { name.length() > 300 ? name.substring(0, 300) : name, st });
			}
			if (any) titles++;
		}
		if (titles == 0) throw invalid("No journal with a valid ISSN was found in the file.");
		List<String> issns = new ArrayList<>(), names = new ArrayList<>(), statuses = new ArrayList<>();
		byIssn.forEach((k, v) -> { issns.add(k); names.add(v[0]); statuses.add(v[1]); });
		return new Parsed(titles, issns, names, statuses);
	}

	private static int rank(String status) { return switch (status) { case "active" -> 0; case "inactive" -> 1; default -> 2; }; }
	private static String cell(List<String> row, int c) { return c < row.size() ? row.get(c).trim() : ""; }

	/**
	 * An ISSN in the form the website keeps (8 characters, no hyphen), or "" when it isn't a valid one. Excel drops the
	 * leading zeros of an ISSN stored as a number (00284793 becomes 284793), so those are put back; the check digit
	 * confirms the result.
	 */
	static String issn(String raw) {
		String x = raw.replaceAll("[^0-9Xx]", "").toUpperCase();
		if (x.matches("\\d{4,7}")) x = "0".repeat(8 - x.length()) + x;
		if (!x.matches("\\d{7}[\\dX]")) return "";
		int sum = 0;
		for (int i = 0; i < 7; i++) sum += (x.charAt(i) - '0') * (8 - i);
		int check = (11 - sum % 11) % 11;
		return x.charAt(7) == (check == 10 ? 'X' : (char) ('0' + check)) ? x : "";
	}

	private static RuleException invalid(String m) { return new RuleException(HttpStatus.BAD_REQUEST, m); }
}
