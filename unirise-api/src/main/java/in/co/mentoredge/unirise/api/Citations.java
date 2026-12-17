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
			try { TenantContext.run(t.slug(), () -> refresh()); }
			catch (RuntimeException e) { LOG.warn("Citation counts for {} skipped: {}", t.slug(), e.getMessage()); }
		}
	}

	/** Asks OpenAlex for the citations of every submitted publication with a DOI, for the current institution. */
	public Map<String, Object> refresh() {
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
		return Json.of("papers", (long) doiOf.size(), "found", (long) counted);
	}

	private static String blank(String s) { return s == null || s.isEmpty() ? null : s; }
}
