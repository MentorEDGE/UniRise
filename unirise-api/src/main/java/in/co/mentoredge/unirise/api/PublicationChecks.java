package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.api.PublicationLookup.Author;
import in.co.mentoredge.unirise.api.PublicationLookup.Checks;
import in.co.mentoredge.unirise.api.PublicationLookup.Found;
import in.co.mentoredge.unirise.tenancy.TenantContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Automatic checks of submitted publications against Crossref and OpenAlex (2026-12-14). Each submitted publication
 * with a DOI is checked in the background: the DOI is registered, and the title, year, authorship, the institution in
 * the affiliation, the journal and the ISSN agree with what was entered. The Office of Research sees the result and
 * stays the approver; "Verified" entries can be approved together, by the Office, in one step.
 */
@Service
public class PublicationChecks {
	public static final String VERIFIED = "Verified", REVIEW = "Review", NOT_FOUND = "NotFound", UNCHECKED = "Unchecked";
	private static final Logger LOG = LoggerFactory.getLogger(PublicationChecks.class);
	private static final Set<String> STOP = Set.of("of", "the", "and", "for", "in", "at");

	private final JdbcClient db;
	private final PublicationLookup lookup;
	private final InstitutionSettings settings;
	/** One check at a time: polite to the free sources, and a check takes about a second. */
	private final ExecutorService worker = Executors.newSingleThreadExecutor(Thread.ofVirtual().name("publication-check").factory());

	public PublicationChecks(@Qualifier("tenantJdbc") JdbcClient db, PublicationLookup lookup, InstitutionSettings settings) {
		this.db = db;
		this.lookup = lookup;
		this.settings = settings;
	}

	/** Checks a publication in the background, for the institution of the current request. */
	public void later(String recordId) {
		String slug = TenantContext.current();
		if (slug == null) return;
		worker.execute(() -> TenantContext.run(slug, () -> {
			try { run(recordId); } catch (RuntimeException e) { LOG.warn("Publication check of {} failed: {}", recordId, e.toString()); }
		}));
	}

	/** Checks a publication now and stores the result; empty when the record is not a publication. */
	public Optional<Map<String, Object>> run(String recordId) {
		var row = db.sql("SELECT owner, data::text AS data FROM record WHERE id = :id AND kind = 'publications'").param("id", recordId)
			.query((r, n) -> new String[] { r.getString("owner"), r.getString("data") }).optional();
		if (row.isEmpty()) return Optional.empty();
		Map<String, Object> rec = Json.map(row.get()[1]);
		String owner = row.get()[0];
		var who = db.sql("SELECT name, coalesce(orcid, '') AS orcid FROM researcher WHERE employee_id = :c").param("c", owner)
			.query((r, n) -> new String[] { r.getString("name"), r.getString("orcid") }).optional().orElse(new String[] { "", "" });
		Map<String, Object> result = evaluate(rec, who[0], who[1], Json.str(settings.get().get("institutionName")));
		store(recordId, result, fingerprint(rec, owner));
		return Optional.of(result);
	}

	/** The comparison itself (no storage): status, the list of checks, and what the sources hold. */
	Map<String, Object> evaluate(Map<String, Object> r, String facultyName, String facultyOrcid, String institution) {
		List<Map<String, Object>> checks = new ArrayList<>();
		String raw = Json.str(r.get("doi")).trim(), doi = PublicationLookup.normalize(raw);
		if (doi.isEmpty()) return result(UNCHECKED, List.of(check("DOI", null, raw.isEmpty() ? "No DOI was entered, so nothing could be checked." : "A web link was entered, not a DOI, so nothing could be checked.")), null, "");
		Optional<Found> got;
		try { got = lookup.lookup(doi); }
		catch (PublicationLookup.Unavailable e) { return result(UNCHECKED, List.of(check("DOI", null, e.getMessage())), null, doi); }
		if (got.isEmpty()) return result(NOT_FOUND, List.of(check("DOI registered", false, "Neither Crossref nor OpenAlex knows this DOI. It may be mistyped, or the paper may not have a DOI.")), null, doi);
		Found f = got.get();
		checks.add(check("DOI registered", true, "Found in " + String.join(" and ", f.sources()) + "."));

		String title = Json.str(r.get("title"));
		boolean titleOk = !f.title().isEmpty() && similar(title, f.title(), 0.8);
		checks.add(check("Title", f.title().isEmpty() ? null : titleOk, titleOk ? "Matches." : f.title().isEmpty() ? "No title registered." : "Registered title: " + f.title()));

		long year = Json.num(r.get("year")).longValue();
		Boolean yearOk = f.year() == null ? null : Math.abs(f.year() - year) <= 1; // online first and print a year apart
		checks.add(check("Year", yearOk, yearOk == null ? "No year registered." : yearOk ? "Matches (" + f.year() + ")." : "Registered year: " + f.year()));

		int at = authorIndex(f.authors(), facultyName, facultyOrcid);
		checks.add(check("Faculty member is an author", at >= 0, at >= 0 ? "Author " + (at + 1) + " of " + f.authors().size() + ": " + f.authors().get(at).name() + "."
			: f.authors().isEmpty() ? "No authors registered." : "Not among the " + f.authors().size() + " registered authors (" + names(f.authors()) + ")."));

		Boolean affOk = null;
		String affNote = "Could not be confirmed: the faculty member was not found among the authors.";
		if (at >= 0) {
			List<String> inst = f.authors().get(at).institutions();
			if (inst.isEmpty()) affNote = "No affiliation is registered for this author.";
			else if (inst.stream().anyMatch(i -> sameInstitution(i, institution))) { affOk = true; affNote = "Lists " + institution + "."; }
			else { affOk = false; affNote = "Registered affiliation: " + String.join("; ", inst.subList(0, Math.min(3, inst.size()))); }
		}
		checks.add(check("University in the affiliation", affOk, affNote));

		String venue = Json.str(r.get("venue")), issn = PublicationLookup.issn(Json.str(r.get("issn")));
		if (!venue.isBlank() && !f.venue().isEmpty()) {
			boolean ok = similar(venue, f.venue(), 0.6) || (!issn.isEmpty() && f.issns().contains(issn));
			checks.add(check("Journal / venue", ok, ok ? "Matches." : "Registered: " + f.venue()));
		}
		if (!issn.isEmpty() && !f.issns().isEmpty()) {
			boolean ok = f.issns().contains(issn);
			checks.add(check("ISSN", ok, ok ? "Matches." : "Registered ISSN: " + String.join(", ", f.issns())));
		}
		String type = Json.str(r.get("entryType"));
		if (f.entryType() != null && !type.isEmpty() && !f.entryType().equals(type)) checks.add(check("Type", false, "Registered as a " + f.entryType().toLowerCase() + "."));

		boolean anyFalse = checks.stream().anyMatch(c -> Boolean.FALSE.equals(c.get("ok")));
		boolean core = titleOk && Boolean.TRUE.equals(yearOk) && at >= 0 && Boolean.TRUE.equals(affOk);
		return result(anyFalse || !core ? REVIEW : VERIFIED, checks, f, doi);
	}

	// ---------- storage ----------

	private void store(String id, Map<String, Object> res, String fingerprint) {
		db.sql("""
			INSERT INTO publication_check(record_id, doi, status, checks, found, fingerprint, checked_at)
			VALUES (:id, :doi, :s, CAST(:c AS jsonb), CAST(:f AS jsonb), :fp, now())
			ON CONFLICT (record_id) DO UPDATE SET doi = EXCLUDED.doi, status = EXCLUDED.status, checks = EXCLUDED.checks, found = EXCLUDED.found,
			fingerprint = EXCLUDED.fingerprint, checked_at = EXCLUDED.checked_at""")
			.param("id", id).param("doi", Json.str(res.get("doi"))).param("s", res.get("status")).param("c", Json.write(res.get("checks")))
			.param("f", res.get("found") == null ? null : Json.write(res.get("found"))).param("fp", fingerprint).update();
	}

	/** Every stored check, by record id, marked stale when the entry changed after it was checked. */
	public Map<String, Object> all() {
		Map<String, String> now = new LinkedHashMap<>();
		db.sql("SELECT id, owner, data::text AS data FROM record WHERE kind = 'publications'").query((r, n) -> {
			now.put(r.getString("id"), fingerprint(Json.map(r.getString("data")), r.getString("owner")));
			return null;
		}).list();
		Map<String, Object> out = new LinkedHashMap<>();
		db.sql("SELECT record_id, doi, status, checks::text AS checks, found::text AS found, fingerprint, checked_at FROM publication_check").query((r, n) -> {
			String id = r.getString("record_id");
			if (!now.containsKey(id)) return null;
			out.put(id, Json.of("status", r.getString("status"), "doi", r.getString("doi"), "checks", Json.list(r.getString("checks")),
				"found", r.getString("found") == null ? null : Json.map(r.getString("found")), "checkedAt", r.getTimestamp("checked_at").toInstant().toString(),
				"current", r.getString("fingerprint").equals(now.get(id))));
			return null;
		}).list();
		return out;
	}

	/** Whether a publication's stored check is Verified and was made on the entry as it stands. */
	public boolean verifiedNow(String id) {
		var row = db.sql("SELECT r.owner, r.data::text AS data, c.status, c.fingerprint FROM record r JOIN publication_check c ON c.record_id = r.id WHERE r.id = :id AND r.kind = 'publications'")
			.param("id", id).query((x, n) -> new String[] { x.getString("owner"), x.getString("data"), x.getString("status"), x.getString("fingerprint") }).optional();
		return row.isPresent() && VERIFIED.equals(row.get()[2]) && row.get()[3].equals(fingerprint(Json.map(row.get()[1]), row.get()[0]));
	}

	/** Queues a check of every publication waiting for the Office that has no up-to-date check. Returns how many. */
	public int checkPending() {
		Map<String, Object> have = all();
		List<String> ids = db.sql("SELECT id FROM record WHERE kind = 'publications' AND status IN ('Submitted', 'UnderReview') ORDER BY updated_at").query(String.class).list();
		int n = 0;
		for (String id : ids) {
			Object c = have.get(id);
			if (c == null || !Boolean.TRUE.equals(Json.obj(c).get("current")) || UNCHECKED.equals(Json.obj(c).get("status"))) { later(id); n++; }
		}
		return n;
	}

	// ---------- comparisons ----------

	/** Whether two texts share most of their words (case, punctuation and accents ignored), or one contains the other. */
	static boolean similar(String a, String b, double threshold) {
		String x = Checks.norm(a), y = Checks.norm(b);
		if (x.isEmpty() || y.isEmpty()) return false;
		if (x.equals(y) || (Math.min(x.length(), y.length()) >= 12 && (x.contains(y) || y.contains(x)))) return true;
		Set<String> s = new HashSet<>(Arrays.asList(x.split(" "))), t = new HashSet<>(Arrays.asList(y.split(" ")));
		Set<String> both = new HashSet<>(s);
		both.retainAll(t);
		Set<String> any = new HashSet<>(s);
		any.addAll(t);
		return (double) both.size() / any.size() >= threshold;
	}

	/** The faculty member's position among the authors: by ORCID, else surname plus first initial, else all name words; -1 if absent. */
	static int authorIndex(List<Author> authors, String name, String orcid) {
		if (!orcid.isBlank()) for (int i = 0; i < authors.size(); i++) if (orcid.equalsIgnoreCase(authors.get(i).orcid())) return i;
		String[] words = Checks.norm(name.replaceFirst("(?i)^(dr|prof|mr|mrs|ms)\\.?\\s+", "")).split(" ");
		if (words.length == 0 || words[0].isEmpty()) return -1;
		String family = words[words.length - 1], initial = words[0].substring(0, 1);
		for (int i = 0; i < authors.size(); i++) {
			Author a = authors.get(i);
			String fam = Checks.norm(a.family()), given = Checks.norm(a.given());
			if (fam.equals(family) && (given.isEmpty() || given.startsWith(initial))) return i;
		}
		for (int i = 0; i < authors.size(); i++) { // names written in another order ("Sharma Rajesh")
			Set<String> have = new HashSet<>(Arrays.asList(Checks.norm(authors.get(i).name()).split(" ")));
			if (Arrays.stream(words).filter(w -> w.length() > 1).allMatch(have::contains)) return i;
		}
		return -1;
	}

	/** Whether an affiliation names the institution: every significant word of the institution's name appears in it. */
	static boolean sameInstitution(String affiliation, String institution) {
		String aff = " " + Checks.norm(affiliation) + " ";
		List<String> words = Arrays.stream(Checks.norm(institution).split(" ")).filter(w -> !w.isEmpty() && !STOP.contains(w)).toList();
		return !words.isEmpty() && words.stream().allMatch(w -> aff.contains(" " + w + " "));
	}

	private static String names(List<Author> a) {
		List<String> n = a.stream().limit(6).map(Author::name).toList();
		return String.join(", ", n) + (a.size() > 6 ? ", …" : "");
	}

	private static Map<String, Object> check(String name, Boolean ok, String detail) {
		Map<String, Object> m = new LinkedHashMap<>();
		m.put("name", name);
		m.put("ok", ok);
		m.put("detail", detail);
		return m;
	}

	private static Map<String, Object> result(String status, List<Map<String, Object>> checks, Found f, String doi) {
		Map<String, Object> m = new LinkedHashMap<>();
		m.put("status", status);
		m.put("doi", doi);
		m.put("checks", checks);
		m.put("found", f == null ? null : Json.of("title", f.title(), "venue", f.venue(), "year", f.year(), "issns", f.issns(), "entryType", f.entryType(),
			"authors", f.authors().stream().limit(30).map(a -> Json.of("name", a.name(), "orcid", a.orcid(), "institutions", a.institutions())).toList(),
			"openAccess", f.openAccess(), "publisher", f.publisher(), "sources", f.sources()));
		return m;
	}

	/** What the check depends on, so a later change to the entry makes its check out of date. */
	static String fingerprint(Map<String, Object> r, String owner) {
		String s = String.join("|", owner, Json.str(r.get("doi")).trim().toLowerCase(), Json.str(r.get("title")), String.valueOf(Json.num(r.get("year")).longValue()),
			Json.str(r.get("venue")), Json.str(r.get("issn")), Json.str(r.get("entryType")));
		try {
			return java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
		} catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
	}
}
