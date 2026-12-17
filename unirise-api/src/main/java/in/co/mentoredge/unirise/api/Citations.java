package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.tenancy.TenantContext;
import in.co.mentoredge.unirise.tenancy.TenantDirectory;
import in.co.mentoredge.unirise.tenancy.TenantInfo;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Citation counts of publications (2026-12-16), from OpenAlex by each paper's DOI, refreshed once a day, so faculty no
 * longer copy citation numbers by hand; since 2026-12-17 also each paper's field-weighted impact, citation percentile,
 * citations per year and open-access status, and its research topic and UN SDGs, from the same request. Counted per paper recorded in UniRise (not from an author profile, which the
 * sources sometimes merge with someone else's); the website works out each faculty member's citations, h-index and
 * i10-index from these. Only DOIs are sent.
 */
@Service
public class Citations {
	private static final Logger LOG = LoggerFactory.getLogger(Citations.class);
	private final JdbcClient db;
	private final TenantDirectory directory;
	private final PublicationLookup lookup;
	/** One integrity check at a time, after a count the Office started. */
	private final java.util.concurrent.ExecutorService background = java.util.concurrent.Executors.newSingleThreadExecutor(r -> { Thread t = new Thread(r, "integrity-check"); t.setDaemon(true); return t; });

	/** Off in tests, which call refresh() themselves. */
	@org.springframework.beans.factory.annotation.Value("${app.citations.enabled:true}") private boolean enabled;

	public Citations(@Qualifier("tenantJdbc") JdbcClient db, TenantDirectory directory, PublicationLookup lookup) {
		this.db = db;
		this.directory = directory;
		this.lookup = lookup;
	}

	/** Once a day, for every open institution. */
	@Scheduled(initialDelay = 20 * 60_000, fixedDelay = 24 * 60 * 60_000)
	public void everyInstitution() {
		if (!enabled || !lookup.enabled()) return;
		for (TenantInfo t : directory.all()) {
			if (!t.status().matches("sandbox|pilot|active")) continue;
			try { TenantContext.run(t.slug(), () -> refresh(true)); }
			catch (RuntimeException e) { LOG.warn("Citation counts for {} skipped: {}", t.slug(), e.getMessage()); }
		}
	}

	/** Asks OpenAlex for the citations of every submitted publication with a DOI, for the current institution. */
	public Map<String, Object> refresh() { return refresh(false); }

	/**
	 * As refresh(), with the integrity check (Crossref, about 5 seconds per 50 papers) done before returning when
	 * `waitForIntegrity`, else afterwards in the background, so the Office's "Count again now" answers quickly.
	 */
	public Map<String, Object> refresh(boolean waitForIntegrity) {
		Map<String, String> doiOf = new LinkedHashMap<>();
		db.sql("SELECT id, data->>'doi' AS doi FROM record WHERE kind = 'publications' AND status <> 'Draft' AND coalesce(data->>'doi', '') <> ''")
			.query((r, n) -> { String d = PublicationLookup.normalize(r.getString("doi")); if (!d.isEmpty()) doiOf.put(r.getString("id"), d); return null; }).list();
		Map<String, PublicationLookup.Impact> found = lookup.citationImpact(new ArrayList<>(doiOf.values()));
		int counted = 0;
		List<String> gone = new ArrayList<>();
		for (var e : doiOf.entrySet()) {
			PublicationLookup.Impact m = found.get(e.getValue());
			if (m == null) { gone.add(e.getKey()); continue; }
			counted++;
			db.sql("""
				INSERT INTO publication_citation(record_id, doi, cited_by, fwci, percentile, top_percent, by_year, oa_status, oa_url, topic, subfield, field, domain, sdgs, fetched_at)
				VALUES (:id, :doi, :n, :fwci, :pct, :top, CAST(:years AS jsonb), :oa, :url, :topic, :subfield, :field, :domain, CAST(:sdgs AS smallint[]), now())
				ON CONFLICT (record_id) DO UPDATE SET doi = EXCLUDED.doi, cited_by = EXCLUDED.cited_by, fwci = EXCLUDED.fwci, percentile = EXCLUDED.percentile,
					top_percent = EXCLUDED.top_percent, by_year = EXCLUDED.by_year, oa_status = EXCLUDED.oa_status, oa_url = EXCLUDED.oa_url,
					topic = EXCLUDED.topic, subfield = EXCLUDED.subfield, field = EXCLUDED.field, domain = EXCLUDED.domain, sdgs = EXCLUDED.sdgs, fetched_at = EXCLUDED.fetched_at""")
				.param("id", e.getKey()).param("doi", e.getValue()).param("n", m.citedBy()).param("fwci", m.fwci()).param("pct", m.percentile())
				.param("top", m.top()).param("years", Json.write(m.byYear())).param("oa", m.oaStatus()).param("url", m.oaUrl())
				.param("topic", m.topic() == null ? null : m.topic().name()).param("subfield", blank(m.topic() == null ? null : m.topic().subfield()))
				.param("field", blank(m.topic() == null ? null : m.topic().field())).param("domain", blank(m.topic() == null ? null : m.topic().domain()))
				.param("sdgs", "{" + String.join(",", m.sdgs().stream().map(String::valueOf).toList()) + "}").update();
		}
		// A count kept for a DOI that changed or that OpenAlex no longer knows would be someone else's.
		if (!gone.isEmpty()) db.sql("DELETE FROM publication_citation WHERE record_id IN (:ids)").param("ids", gone).update();
		db.sql("DELETE FROM publication_citation c USING record r WHERE r.id = c.record_id AND (r.status = 'Draft' OR coalesce(r.data->>'doi', '') = '')").update();
		if (waitForIntegrity) integrity(doiOf, found);
		else {
			String slug = TenantContext.current();
			background.execute(() -> TenantContext.run(slug, () -> {
				try { integrity(doiOf, found); } catch (RuntimeException e) { LOG.warn("Integrity check for {} failed: {}", slug, e.toString()); }
			}));
		}
		return Json.of("papers", (long) doiOf.size(), "found", (long) counted);
	}

	/**
	 * Research integrity (2026-12-17): retractions, withdrawals, removals and expressions of concern, from Crossref (with
	 * the Retraction Watch database) by DOI, and OpenAlex's retracted flag as a second source. Kept in its own table, read
	 * by Top-Level Management only. When Crossref can't be reached the last result stays as it was.
	 */
	void integrity(Map<String, String> doiOf, Map<String, PublicationLookup.Impact> openAlex) {
		Map<String, PublicationLookup.Notice> notices;
		try { notices = lookup.integrityNotices(new ArrayList<>(doiOf.values())); }
		catch (PublicationLookup.Unavailable e) { LOG.warn("Integrity check skipped: {}", e.getMessage()); return; }
		List<String> clear = new ArrayList<>();
		for (var e : doiOf.entrySet()) {
			PublicationLookup.Notice n = notices.get(e.getValue());
			PublicationLookup.Impact oa = openAlex.get(e.getValue());
			boolean oaRetracted = oa != null && oa.retracted();
			if (n == null && oaRetracted) n = new PublicationLookup.Notice("retraction", null, "", "openalex");
			if (n == null) { clear.add(e.getKey()); continue; }
			String date = n.date().matches("\\d{4}-\\d{2}-\\d{2}") ? n.date() : n.date().matches("\\d{4}-\\d{2}") ? n.date() + "-01" : n.date().matches("\\d{4}") ? n.date() + "-01-01" : null;
			db.sql("""
				INSERT INTO publication_integrity(record_id, doi, notice, notice_doi, notice_date, source, openalex_retracted, checked_at)
				VALUES (:id, :doi, :notice, :ndoi, CAST(:date AS date), :source, :oa, now())
				ON CONFLICT (record_id) DO UPDATE SET doi = EXCLUDED.doi, notice = EXCLUDED.notice, notice_doi = EXCLUDED.notice_doi, notice_date = EXCLUDED.notice_date,
					source = EXCLUDED.source, openalex_retracted = EXCLUDED.openalex_retracted, checked_at = EXCLUDED.checked_at""")
				.param("id", e.getKey()).param("doi", e.getValue()).param("notice", n.type()).param("ndoi", n.noticeDoi()).param("date", date)
				.param("source", n.source().length() > 60 ? n.source().substring(0, 60) : n.source()).param("oa", oaRetracted).update();
		}
		if (!clear.isEmpty()) db.sql("DELETE FROM publication_integrity WHERE record_id IN (:ids)").param("ids", clear).update();
		db.sql("DELETE FROM publication_integrity i USING record r WHERE r.id = i.record_id AND (r.status = 'Draft' OR coalesce(r.data->>'doi', '') = '')").update();
		db.sql("INSERT INTO integrity_run(one, checked_at, papers) VALUES (true, now(), :n) ON CONFLICT (one) DO UPDATE SET checked_at = now(), papers = EXCLUDED.papers")
			.param("n", doiOf.size()).update();
	}

	private static String blank(String s) { return s == null || s.isEmpty() ? null : s; }
}
