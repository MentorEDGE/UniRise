package in.co.mentoredge.unirise.api;

import static in.co.mentoredge.unirise.api.RuleException.forbid;

import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Research integrity for Top-Level Management (2026-12-17): accepted publications with a retraction, withdrawal, removal
 * or expression of concern on record (NIRF deducts marks for retracted papers). Found daily by Citations from Crossref,
 * which carries the Retraction Watch database, and OpenAlex. Only the management role reads it: the Office of Research
 * and faculty never see a flag, as decided on 2026-12-08.
 */
@RestController
public class IntegrityController {
	private final AccessService access;
	private final JdbcClient db;
	private final Records records;

	public IntegrityController(AccessService access, @Qualifier("tenantJdbc") JdbcClient db, Records records) {
		this.access = access;
		this.db = db;
		this.records = records;
	}

	@GetMapping("/api/integrity")
	Map<String, Object> integrity(HttpServletRequest req) {
		Actor a = access.actor(req);
		if (!a.isManagement()) throw forbid("Research integrity is shown to Top-Level Management only.");
		List<Map<String, Object>> flagged = new ArrayList<>();
		db.sql("""
			SELECT i.record_id, i.notice, i.notice_doi, i.notice_date, i.source, i.openalex_retracted, i.first_seen
			FROM publication_integrity i JOIN record r ON r.id = i.record_id
			WHERE r.kind = 'publications' AND r.status = 'Approved' ORDER BY i.notice_date DESC NULLS LAST, i.record_id""")
			.query((r, n) -> {
				Map<String, Object> m = new LinkedHashMap<>();
				m.put("recordId", r.getString("record_id"));
				m.put("notice", r.getString("notice"));
				m.put("noticeDoi", r.getString("notice_doi"));
				m.put("noticeDate", r.getDate("notice_date") == null ? null : r.getDate("notice_date").toLocalDate().toString());
				m.put("source", r.getString("source"));
				m.put("openAlexRetracted", r.getBoolean("openalex_retracted"));
				m.put("firstSeen", r.getTimestamp("first_seen").toInstant().toString());
				return m;
			}).list().forEach(flagged::add);
		// The paper as management sees it elsewhere (title, venue, year, authors, who entered it).
		for (Map<String, Object> m : flagged) records.one("publications", (String) m.get("recordId")).ifPresent(p -> {
			for (String k : List.of("title", "venue", "year", "doi", "entryType", "authors", "facultyId")) m.put(k, p.get(k));
		});
		long checkedPapers = db.sql("SELECT count(*) FROM record WHERE kind = 'publications' AND status = 'Approved' AND coalesce(data->>'doi', '') <> ''").query(Long.class).single();
		var run = db.sql("SELECT checked_at FROM integrity_run").query((r, n) -> r.getTimestamp("checked_at").toInstant().toString()).optional();
		return Json.of("flagged", flagged, "papersWithDoi", checkedPapers, "checkedAt", run.orElse(null));
	}
}
