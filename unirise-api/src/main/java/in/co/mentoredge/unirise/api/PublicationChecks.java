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
 * Since 2026-12-15 also conference papers (a presented paper or poster with the paper's DOI), and the faculty member
 * who entered a paper sees its check too, and can check a draft before submitting it.
 */
@Service
public class PublicationChecks {
	public static final String VERIFIED = "Verified", REVIEW = "Review", NOT_FOUND = "NotFound", UNCHECKED = "Unchecked";
	/** The kinds of entry with a paper to check. */
	public static final List<String> KINDS = List.of("publications", "conferences");
	private static final Logger LOG = LoggerFactory.getLogger(PublicationChecks.class);
	private static final Set<String> STOP = Set.of("of", "the", "and", "for", "in", "at");

	private final JdbcClient db;
	/** Lazy: Records starts these checks when a paper is submitted. */
	@org.springframework.beans.factory.annotation.Autowired @org.springframework.context.annotation.Lazy private Records records;
	private final PublicationLookup lookup;
	private final InstitutionSettings settings;
	/** One check at a time: polite to the free sources, and a check takes about a second. */
	private final ExecutorService worker = Executors.newSingleThreadExecutor(Thread.ofVirtual().name("publication-check").factory());

	/** The Scopus and Web of Science lists for the indexing lines; null only in unit tests. */
	private final JournalLists journalLists;

	public PublicationChecks(@Qualifier("tenantJdbc") JdbcClient db, PublicationLookup lookup, InstitutionSettings settings, JournalLists journalLists) {
		this.journalLists = journalLists;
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

	/** Checks a publication or conference paper now and stores the result; empty when the record is neither. */
	public Optional<Map<String, Object>> run(String recordId) {
		var row = db.sql("SELECT kind, owner, data::text AS data FROM record WHERE id = :id AND kind IN ('publications', 'conferences')").param("id", recordId)
			.query((r, n) -> new String[] { r.getString("kind"), r.getString("owner"), r.getString("data") }).optional();
		if (row.isEmpty()) return Optional.empty();
		String kind = row.get()[0], owner = row.get()[1];
		Map<String, Object> rec = Json.map(row.get()[2]);
		var who = db.sql("SELECT name, coalesce(orcid, '') AS orcid FROM researcher WHERE employee_id = :c").param("c", owner)
			.query((r, n) -> new String[] { r.getString("name"), r.getString("orcid") }).optional().orElse(new String[] { "", "" });
		Map<String, Object> result = evaluate(paper(kind, rec), who[0], who[1], Json.str(settings.get().get("institutionName")));
		store(recordId, result, fingerprint(kind, rec, owner));
		if (VERIFIED.equals(result.get("status"))) records.acceptVerified(kind, recordId); // publications only; waiting entries only
		return Optional.of(result);
	}

	/** Whether an entry has a paper to check: every publication; a conference entry only with a DOI. */
	static boolean checkable(String kind, Map<String, Object> r) {
		return kind.equals("publications") || (kind.equals("conferences") && !Json.str(r.get("doi")).isBlank());
	}

	/**
	 * A conference entry in a publication's terms: paper title, year of the conference, conference name as the venue.
	 * The proceedings' name rarely matches the conference's word for word, so for conferences a different venue is
	 * shown, not counted against the paper ("venueLoose").
	 */
	static Map<String, Object> paper(String kind, Map<String, Object> r) {
		if (!kind.equals("conferences")) return r;
		String from = Json.str(r.get("fromDate"));
		return Json.of("doi", Json.str(r.get("doi")), "title", Json.str(r.get("paperTitle")), "year", from.length() >= 4 ? Long.parseLong(from.substring(0, 4)) : 0L,
			"venue", Json.str(r.get("conferenceName")), "issn", "", "entryType", "", "venueLoose", true);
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
		if (Boolean.TRUE.equals(r.get("venueLoose"))) {
			String event = f.event().name().isEmpty() ? f.venue() : f.event().name();
			if (!venue.isBlank() && !event.isEmpty()) {
				boolean ok = similar(venue, event, 0.6) || similar(venue, f.venue(), 0.6);
				checks.add(check("Conference", ok ? true : null, ok ? "Matches." : "Registered as: " + event + (f.venue().isEmpty() || f.venue().equals(event) ? "" : " (in " + f.venue() + ")") + "."));
			}
		} else if (!venue.isBlank() && !f.venue().isEmpty()) {
			boolean ok = similar(venue, f.venue(), 0.6) || (!issn.isEmpty() && f.issns().contains(issn));
			checks.add(check("Journal / venue", ok, ok ? "Matches." : "Registered: " + f.venue()));
		}
		if (!issn.isEmpty() && !f.issns().isEmpty()) {
			boolean ok = f.issns().contains(issn);
			checks.add(check("ISSN", ok, ok ? "Matches." : "Registered ISSN: " + String.join(", ", f.issns())));
		}
		String type = Json.str(r.get("entryType"));
		if (f.entryType() != null && !type.isEmpty() && !f.entryType().equals(type)) checks.add(check("Type", false, "Registered as a " + f.entryType().toLowerCase() + "."));

		// The indexing the faculty member reported, against the indexes' own journal lists (2026-12-16).
		String claim = Json.str(r.get("indexing")).trim();
		if (!Boolean.TRUE.equals(r.get("venueLoose")) && !claim.isEmpty() && journalLists != null) {
			List<String> ids = new ArrayList<>(f.issns());
			if (!issn.isEmpty() && !ids.contains(issn)) ids.add(issn);
			boolean journal = "Journal Article".equals(type.isEmpty() ? f.entryType() : type);
			Map<String, String> loaded = journalLists.loadedAt();
			for (String src : indexesClaimed(claim)) checks.add(indexCheck(src, ids, loaded, journal));
			if (claim.toUpperCase().contains("UGC")) checks.add(check("UGC-CARE", null, "Can't be checked automatically: UGC-CARE publishes no list to compare with."));
		}

		boolean anyFalse = checks.stream().anyMatch(c -> Boolean.FALSE.equals(c.get("ok")));
		boolean core = titleOk && Boolean.TRUE.equals(yearOk) && at >= 0 && Boolean.TRUE.equals(affOk);
		return result(anyFalse || !core ? REVIEW : VERIFIED, checks, f, doi);
	}

	/** The indexes a reported indexing names: "Scopus", "Web of Science", "Scopus + WoS". */
	static List<String> indexesClaimed(String claim) {
		String c = claim.toLowerCase();
		List<String> out = new ArrayList<>();
		if (c.contains("scopus")) out.add("scopus");
		if (c.contains("web of science") || c.matches(".*\\bwos\\b.*")) out.add("wos");
		return out;
	}

	private static final java.time.format.DateTimeFormatter SHOWN = java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy", java.util.Locale.ENGLISH);

	/** One index's line: on its list (true), not on it or discontinued (false), or couldn't be told (null). */
	Map<String, Object> indexCheck(String src, List<String> issns, Map<String, String> loaded, boolean journal) {
		String name = JournalLists.NAMES.get(src), label = name + " indexing";
		if (!loaded.containsKey(src)) return check(label, null, "The " + name + " journal list isn't loaded yet, so this couldn't be confirmed.");
		if (issns.isEmpty()) return check(label, null, "No ISSN is entered or registered for this paper, so the " + name + " list couldn't be searched.");
		String asOf = java.time.Instant.parse(loaded.get(src)).atZone(java.time.ZoneId.of("Asia/Kolkata")).format(SHOWN);
		JournalLists.Match m = journalLists.find(src, issns);
		String ids = String.join(", ", issns.stream().map(i -> i.substring(0, 4) + "-" + i.substring(4)).toList());
		if (m == null) return journal
			? check(label, false, "ISSN " + ids + " is not on the " + name + " journal list (list of " + asOf + ").")
			: check(label, null, "ISSN " + ids + " is not on the " + name + " journal list (list of " + asOf + "); books and proceedings may be covered separately.");
		return switch (m.status()) {
			case "active" -> check(label, true, "On the " + name + " list as " + m.title() + ".");
			case "inactive" -> check(label, null, "On the " + name + " list as " + m.title() + ", marked inactive: " + name + " no longer adds new papers from it. It may have been covered when this paper appeared.");
			default -> check(label, false, name + " discontinued " + m.title() + " for quality reasons. Check whether this paper appeared before its coverage ended.");
		};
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

	/** Every stored check of one kind of entry, by record id, marked stale when the entry changed after it was checked. */
	public Map<String, Object> all(String kind) { return stored(" WHERE kind = :k", Map.of("k", kind)); }

	/** The checks of the entries a faculty member entered (both kinds). */
	public Map<String, Object> ofOwner(String code) { return stored(" WHERE kind IN ('publications', 'conferences') AND owner = :o", Map.of("o", code)); }

	private Map<String, Object> stored(String where, Map<String, Object> params) {
		Map<String, String> now = new LinkedHashMap<>();
		db.sql("SELECT id, kind, owner, data::text AS data FROM record" + where).params(params).query((r, n) -> {
			now.put(r.getString("id"), fingerprint(r.getString("kind"), Json.map(r.getString("data")), r.getString("owner")));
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

	/** Whether an entry's stored check is Verified and was made on the entry as it stands. */
	public boolean verifiedNow(String kind, String id) {
		var row = db.sql("SELECT r.owner, r.data::text AS data, c.status, c.fingerprint FROM record r JOIN publication_check c ON c.record_id = r.id WHERE r.id = :id AND r.kind = :k")
			.param("id", id).param("k", kind).query((x, n) -> new String[] { x.getString("owner"), x.getString("data"), x.getString("status"), x.getString("fingerprint") }).optional();
		return row.isPresent() && VERIFIED.equals(row.get()[2]) && row.get()[3].equals(fingerprint(kind, Json.map(row.get()[1]), row.get()[0]));
	}

	/** Queues a check of every entry of this kind waiting for the Office that has a paper and no up-to-date check. Returns how many. */
	public int checkPending(String kind) {
		Map<String, Object> have = all(kind);
		int n = 0;
		for (String[] row : db.sql("SELECT id, data::text AS data FROM record WHERE kind = :k AND status IN ('Submitted', 'UnderReview') ORDER BY updated_at").param("k", kind)
			.query((r, i) -> new String[] { r.getString("id"), r.getString("data") }).list()) {
			Map<String, Object> data = Json.map(row[1]);
			if (!checkable(kind, data)) continue;
			Object c = have.get(row[0]);
			if (c != null && PublicationLookup.normalize(Json.str(data.get("doi"))).isEmpty()) continue; // no DOI: nothing new to learn
			if (c == null || !Boolean.TRUE.equals(Json.obj(c).get("current")) || UNCHECKED.equals(Json.obj(c).get("status"))) { later(row[0]); n++; }
		}
		return n;
	}

	@org.springframework.beans.factory.annotation.Autowired private in.co.mentoredge.unirise.tenancy.TenantDirectory directory;

	/**
	 * Every hour, for every open institution, checks the waiting papers whose check is missing, out of date or could not
	 * be made (Crossref and OpenAlex unreachable), so a verified publication is accepted without anyone asking.
	 */
	@org.springframework.scheduling.annotation.Scheduled(initialDelay = 10 * 60_000, fixedDelay = 60 * 60_000)
	public void retryWaiting() {
		if (!lookup.enabled()) return;
		for (var t : directory.all()) {
			if (!t.status().matches("sandbox|pilot|active")) continue;
			try { TenantContext.run(t.slug(), () -> { for (String k : KINDS) checkPending(k); }); }
			catch (RuntimeException e) { LOG.warn("Waiting papers of {} not checked: {}", t.slug(), e.getMessage()); }
		}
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

	/**
	 * The faculty member's position among the authors: by ORCID where the name agrees too, else surname plus first
	 * initial, else all name words; -1 if absent. An ORCID alone is not enough (2026-12-15): ORCIDs are sometimes
	 * attached to the wrong papers in the sources, and a verified publication is accepted without the Office.
	 */
	static int authorIndex(List<Author> authors, String name, String orcid) {
		String[] words = Checks.norm(name.replaceFirst("(?i)^(dr|prof|mr|mrs|ms)\\.?\\s+", "")).split(" ");
		if (words.length == 0 || words[0].isEmpty()) return -1;
		String family = words[words.length - 1], initial = words[0].substring(0, 1);
		Set<String> mine = new HashSet<>(Arrays.asList(words));
		if (!orcid.isBlank()) for (int i = 0; i < authors.size(); i++) {
			Author a = authors.get(i);
			if (!orcid.equalsIgnoreCase(a.orcid())) continue;
			Set<String> theirs = new HashSet<>(Arrays.asList(Checks.norm(a.name()).split(" ")));
			theirs.add(Checks.norm(a.family()));
			if (theirs.stream().anyMatch(w -> w.length() > 1 && mine.contains(w))) return i; // same ORCID and a shared name
		}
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
	static String fingerprint(String kind, Map<String, Object> r, String owner) {
		String s = kind.equals("conferences")
			? String.join("|", "conference", owner, Json.str(r.get("doi")).trim().toLowerCase(), Json.str(r.get("paperTitle")), Json.str(r.get("fromDate")), Json.str(r.get("conferenceName")))
			: String.join("|", owner, Json.str(r.get("doi")).trim().toLowerCase(), Json.str(r.get("title")), String.valueOf(Json.num(r.get("year")).longValue()),
				Json.str(r.get("venue")), Json.str(r.get("issn")), Json.str(r.get("entryType")));
		try {
			return java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
		} catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
	}
}
