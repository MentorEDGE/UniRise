package in.co.mentoredge.unirise.api;

import static in.co.mentoredge.unirise.api.RuleException.forbid;
import static in.co.mentoredge.unirise.api.RuleException.invalid;
import static in.co.mentoredge.unirise.api.RuleException.notFound;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.stereotype.Service;

/**
 * The workflow records of the seven kinds (G4-G15, G39), ported rule for rule from rdms-web/src/lib/domain.ts:
 * faculty create, edit and submit their own entries; only the Office of Research starts reviews, approves, requests
 * changes or rejects, and records funding outcomes. Records are kept as the UI's JSON; the server indexes owner, status
 * and the faculty credited on each one.
 */
@Service
public class Records {
	public static final List<String> KINDS = List.of("publications", "grants", "seedMoney", "fdps", "conferences", "awards", "ipr", "students", "industry");
	static final Map<String, String> PREFIX = Map.of("publications", "PUB", "grants", "GRT", "seedMoney", "SM", "fdps", "FDP", "conferences", "CNF", "awards", "AWD", "ipr", "IPR", "students", "STU", "industry", "IND");
	/** A whole number in Indian grouping (5,00,000; 1,25,00,000): Java's number formats group only in threes. */
	static String indian(long n) {
		String s = Long.toString(Math.abs(n));
		if (s.length() > 3) {
			String head = s.substring(0, s.length() - 3), tail = s.substring(s.length() - 3);
			StringBuilder b = new StringBuilder();
			for (int i = 0; i < head.length(); i++) { if (i > 0 && (head.length() - i) % 2 == 0) b.append(','); b.append(head.charAt(i)); }
			s = b + "," + tail;
		}
		return n < 0 ? "-" + s : s;
	}

	static final List<String> PUB_TYPES = List.of("Journal Article", "Book", "Book Chapter", "Conference Paper", "Technical Report");
	static final List<String> AUTHOR_KINDS = List.of("Faculty", "Student", "External", "Ex-Faculty", "Ex-Student");
	static final List<String> LEVELS = List.of("Institutional", "State", "National", "International");
	static final List<String> AWARD_CATEGORIES = List.of("Award", "Honour / Distinction", "Fellowship of a Learned Society", "Best Paper / Presentation", "Academic or Editorial Recognition", "Scholarship / Travel Grant");
	/** A conference the faculty member conducted (2026-12-07): its participation value and the organiser roles. */
	static final String CONDUCTED = "Organised";
	static final List<String> CONDUCT_ROLES = List.of("Convener", "Co-convener", "Organising Secretary", "Coordinator", "Organising Committee Member");
	/** Photographs of the occasion on an award (2026-12-07), beside the certificate. */
	static final int AWARD_PHOTOS_MAX = 5;
	static final List<String> IP_TYPES = List.of("Patent", "Design", "Copyright", "Trademark", "Other");
	static final List<String> IP_STATUSES = List.of("Filed", "Published", "Granted / Registered");
	static final List<String> IP_OWNERS = List.of("University", "Individual(s)", "Joint", "Other");
	/** Applied → Ongoing (sanctioned, the project running) → Completed; or Not Sanctioned. Set by the Office of Research. */
	static final List<String> GRANT_OUTCOMES = List.of("Applied", "Ongoing", "Completed", "Not Sanctioned");
	/** Student collaborations (2026-12-07): research with PhD and Masters students. */
	static final List<String> STUDENT_DEGREES = List.of("PhD", "Masters", "MPhil");
	static final List<String> STUDENT_ROLES = List.of("Supervisor", "Co-supervisor", "Project Guide", "Co-author / Collaborator", "Mentor");
	static final List<String> STUDENT_COLLAB_TYPES = List.of("Thesis / Dissertation", "Research Project", "Joint Publication", "Patent / IP", "Conference Presentation", "Competition / Hackathon", "Other");
	/** Industry projects (2026-12-07): work done with companies. */
	static final List<String> INDUSTRY_PROJECT_TYPES = List.of("Consultancy", "Sponsored Research", "Joint Research", "Product / Technology Development", "Testing & Services", "Training / Internship Programme", "Other");
	static final List<String> INDUSTRY_ROLES = List.of("Principal Investigator", "Co-Investigator", "Consultant", "Team Member");
	static final List<String> WORK_STATUS = List.of("Ongoing", "Completed");
	static final List<String> DECISIONS = List.of("Approved", "Rework", "Rejected");
	/** Sensible bounds on what is typed (2026-12-08), mirrored in the website's types.ts (FIELD_LIMITS). */
	static final int EARLIEST_YEAR = 1950, MAX_TEXT = 5000, MAX_DURATION_MONTHS = 120, MAX_FDP_DAYS = 366, MAX_CONFERENCE_DAYS = 31, MAX_HOURS_PER_DAY = 10;
	static final double MAX_AMOUNT = 10_000_000_000d, MAX_IMPACT_FACTOR = 1000, MAX_COUNT = 100_000;
	/** The date fields of each kind, with the label used in messages. */
	static final Map<String, Map<String, String>> DATES = Map.of(
		"grants", Map.of("appliedDate", "Applied date"), "seedMoney", Map.of("appliedDate", "Applied date"),
		"fdps", Map.of("fromDate", "From date", "toDate", "To date"), "conferences", Map.of("fromDate", "From date", "toDate", "To date"),
		"awards", Map.of("awardDate", "Date received"), "ipr", Map.of("filingDate", "Filing date", "grantDate", "Grant / registration date"),
		"students", Map.of("fromDate", "Start date", "toDate", "End date"), "industry", Map.of("fromDate", "Start date", "toDate", "End date"));
	/** The money fields of each kind: 0 up to ₹1,000 crore. */
	static final Map<String, Map<String, String>> AMOUNTS = Map.of(
		"grants", Map.of("appliedAmount", "Applied amount"), "conferences", Map.of("registrationFee", "Registration fee", "amountClaimed", "Amount claimed", "sponsorAmount", "Sponsorship amount"),
		"awards", Map.of("prizeAmount", "Prize amount"), "industry", Map.of("amount", "Project value"));

	/** A real calendar date written YYYY-MM-DD. */
	static boolean realDate(String s) {
		if (!s.matches("\\d{4}-\\d{2}-\\d{2}")) return false;
		try { LocalDate.parse(s); return true; } catch (java.time.DateTimeException e) { return false; }
	}

	/** Whole days from one date to another, counting both (1 for a one-day event). */
	static long daysInclusive(String from, String to) { return java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(from), LocalDate.parse(to)) + 1; }

	/** The bounds every kind shares: text length, real dates from 1950, and money from 0 to ₹1,000 crore. */
	static void bounds(String kind, Map<String, Object> r) {
		for (var e : r.entrySet()) if (e.getValue() instanceof String v && v.length() > MAX_TEXT) throw invalid("Keep each field under " + indian(MAX_TEXT) + " characters.");
		for (var e : DATES.getOrDefault(kind, Map.of()).entrySet()) {
			String v = Json.str(r.get(e.getKey()));
			if (!v.isEmpty() && (!realDate(v) || v.compareTo(EARLIEST_YEAR + "-01-01") < 0)) throw invalid(e.getValue() + " must be a real date, from " + EARLIEST_YEAR + " onwards.");
		}
		for (var e : AMOUNTS.getOrDefault(kind, Map.of()).entrySet()) {
			double v = Json.dbl(r.get(e.getKey()));
			if (v < 0) throw invalid(e.getValue() + " cannot be negative.");
			if (v > MAX_AMOUNT) throw invalid(e.getValue() + " is too large: the most is ₹1,000 crore.");
		}
	}
	static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");

	/** Field name to type, per kind (SPECS in domain.ts). Workflow fields are never taken from input. */
	static final Map<String, Map<String, String>> SPECS = Map.of(
		"publications", spec("entryType:s category:s title:s doi:s month:s year:n issn:s venue:s indexing:s quartile:s impactFactor:n erfRelated:b projectReference:s openAccess:b authors:authors pdfName:s attachments:files"),
		"grants", spec("unit:s grantType:s utn:s title:s description:s callTitle:s callSource:s source:s agency:s agencyComment:s appliedDate:s appliedAmount:n durationMonths:n erfRelated:b matchingGrant:b contactNumber:s investigators:investigators enclosures:strings otherRemarks:s attachments:files"),
		"seedMoney", spec("appliedDate:s category:s title:s abstract:s requestedAmount:n investigators:investigators attachments:files"),
		"fdps", spec("role:s programmeType:s title:s organiser:s sponsoredBy:s mode:s level:s fromDate:s toDate:s hours:n outcome:s certificateName:s attachments:files"),
		"conferences", spec("participation:s conferenceName:s paperTitle:s doi:s organiser:s venue:s country:s level:s mode:s fromDate:s toDate:s proceedingsIndexed:s funding:s registrationFee:n amountClaimed:n award:s certificateName:s organisingRole:s sponsoredBy:s sponsorAmount:n participants:n papersPresented:n reportName:s attachments:files"),
		"awards", spec("category:s title:s awardedBy:s level:s awardDate:s citation:s prizeAmount:n certificateName:s photos:strings attachments:files"),
		"students", spec("studentName:s enrolmentNumber:s degree:s programme:s collaborationType:s role:s title:s fromDate:s toDate:s workStatus:s outcome:s linkedRecords:s documentName:s attachments:files"),
		"industry", spec("company:s sector:s projectType:s title:s description:s role:s amount:n fromDate:s toDate:s workStatus:s contactPerson:s outcome:s agreementName:s attachments:files"),
		"ipr", spec("ipType:s ipTypeOther:s title:s description:s stage:s applicationNumber:s filingDate:s grantDate:s office:s owner:s ownerOther:s funding:s licensed:b licensee:s coOwners:s documentName:s agreementName:s declared:b attachments:files"));

	private static Map<String, String> spec(String s) {
		Map<String, String> m = new LinkedHashMap<>();
		for (String p : s.split(" ")) { String[] kv = p.split(":"); m.put(kv[0], kv[1]); }
		return m;
	}

	private final JdbcClient db;
	private final TransactionTemplate tx;
	private final InstitutionSettings settings;
	private final UploadCleanup uploads;
	private final Notifier notifier;
	private final DecisionMail decisionMail;
	@org.springframework.beans.factory.annotation.Autowired private Webhooks webhooks;
	/** Publications are checked against Crossref and OpenAlex when submitted (2026-12-14). */
	@org.springframework.beans.factory.annotation.Autowired @org.springframework.context.annotation.Lazy private PublicationChecks publicationChecks;

	public Records(@Qualifier("tenantJdbc") JdbcClient db, TransactionTemplate tx, InstitutionSettings settings, UploadCleanup uploads, Notifier notifier, DecisionMail decisionMail) {
		this.tx = tx;
		this.db = db;
		this.settings = settings;
		this.uploads = uploads;
		this.notifier = notifier;
		this.decisionMail = decisionMail;
	}

	static String now() { return Instant.now().toString(); }

	static String today() { return LocalDate.now(INDIA).toString(); }

	static void requireKind(String kind) { if (!KINDS.contains(kind)) throw notFound("Entry type"); }

	// ---------- reading ----------

	/** All records of a kind, in the UI's shape (fields + id, facultyId, status, createdAt, updatedAt, history). */
	public List<Map<String, Object>> all(String kind) { return load(" WHERE kind = :k", Map.of("k", kind)); }

	public Optional<Map<String, Object>> one(String kind, String id) { return load(" WHERE kind = :k AND id = :id", Map.of("k", kind, "id", id)).stream().findFirst(); }

	/** Records of a kind changed after `since` (optionally of one status), oldest change first: for integrations (2026-12-01). */
	public List<Map<String, Object>> changedSince(String kind, String status, java.sql.Timestamp since, int limit) {
		Map<String, Object> p = new LinkedHashMap<>(Map.of("k", kind, "since", since));
		if (status != null) p.put("st", status);
		return load(" WHERE kind = :k AND updated_at > :since" + (status == null ? "" : " AND status = :st"), p, "updated_at, id LIMIT " + Math.max(1, Math.min(limit, 5000)));
	}

	/** A record's plain title for other systems: the title, or a conference's name. */
	static String titleOf(Map<String, Object> r) {
		for (String k : List.of("title", "conferenceName", "paperTitle")) { String v = Json.str(r.get(k)).trim(); if (!v.isEmpty()) return v; }
		return "";
	}

	private List<Map<String, Object>> load(String where, Map<String, Object> params) { return load(where, params, "created_at DESC, id DESC"); }

	private List<Map<String, Object>> load(String where, Map<String, Object> params, String order) {
		var q = db.sql("SELECT id, owner, status, data::text AS data, custom::text AS custom, created_at, updated_at FROM record" + where + " ORDER BY " + order);
		for (var e : params.entrySet()) q = q.param(e.getKey(), e.getValue());
		List<Map<String, Object>> rows = q.query((r, n) -> {
			Map<String, Object> m = Json.map(r.getString("data"));
			m.put("id", r.getString("id"));
			m.put("facultyId", r.getString("owner"));
			m.put("status", r.getString("status"));
			m.put("createdAt", r.getTimestamp("created_at").toInstant().toString());
			m.put("updatedAt", r.getTimestamp("updated_at").toInstant().toString());
			Map<String, Object> custom = Json.map(r.getString("custom"));
			if (!custom.isEmpty()) m.put("custom", custom); // the institution's own fields (G29)
			return m;
		}).list();
		if (rows.isEmpty()) return rows;
		Map<String, List<Object>> history = history(rows.stream().map(m -> (String) m.get("id")).toList());
		for (var m : rows) m.put("history", history.getOrDefault((String) m.get("id"), new ArrayList<>()));
		// Publications carry their OpenAlex citation count and impact (Citations, 2026-12-16/17); not saved back, as unknown fields are dropped.
		List<String> pubs = rows.stream().map(m -> (String) m.get("id")).filter(id -> id.startsWith(PREFIX.get("publications"))).toList();
		if (!pubs.isEmpty()) {
			Map<String, Map<String, Object>> byId = new HashMap<>();
			for (var m : rows) byId.put((String) m.get("id"), m);
			db.sql("SELECT record_id, cited_by, fetched_at, fwci, percentile, top_percent, by_year::text AS by_year, oa_status, oa_url, topic, subfield, field, domain, sdgs FROM publication_citation WHERE record_id IN (:ids)")
				.param("ids", pubs).query((r, n) -> {
				Map<String, Object> m = byId.get(r.getString("record_id"));
				m.put("citedBy", (long) r.getInt("cited_by"));
				m.put("citedAt", r.getTimestamp("fetched_at").toInstant().toString());
				// Impact from the same OpenAlex request (2026-12-17); only what OpenAlex has, nothing guessed.
				if (r.getBigDecimal("fwci") != null) m.put("fwci", r.getBigDecimal("fwci").doubleValue());
				if (r.getBigDecimal("percentile") != null) m.put("citePercentile", r.getBigDecimal("percentile").doubleValue());
				if (r.getObject("top_percent") != null) m.put("citedTop", (long) r.getInt("top_percent"));
				Map<String, Object> years = Json.map(r.getString("by_year"));
				if (!years.isEmpty()) m.put("citesByYear", years);
				if (r.getString("oa_status") != null) m.put("oaStatus", r.getString("oa_status"));
				if (r.getString("oa_url") != null) m.put("oaUrl", r.getString("oa_url"));
				// Research topic and UN SDGs (2026-12-17)
				if (r.getString("topic") != null) {
					Map<String, Object> t = new LinkedHashMap<>();
					t.put("name", r.getString("topic"));
					for (String k : List.of("subfield", "field", "domain")) if (r.getString(k) != null) t.put(k, r.getString(k));
					m.put("topic", t);
				}
				java.sql.Array goals = r.getArray("sdgs");
				if (goals != null) {
					List<Long> list = new ArrayList<>();
					for (Object g : (Object[]) goals.getArray()) list.add(((Number) g).longValue());
					if (!list.isEmpty()) m.put("paperSdgs", list);
				}
				return null;
			}).list();
		}
		return rows;
	}

	/** History items in order, keyed by record or profile-update id. */
	Map<String, List<Object>> history(List<String> ids) {
		Map<String, List<Object>> out = new LinkedHashMap<>();
		if (ids.isEmpty()) return out;
		db.sql("SELECT record_id, at, by_name, action, remark FROM record_event WHERE record_id IN (:ids) ORDER BY id").param("ids", ids).query((r, n) -> {
			Map<String, Object> h = Json.of("at", r.getTimestamp("at").toInstant().toString(), "by", r.getString("by_name"), "action", r.getString("action"));
			if (r.getString("remark") != null) h.put("remark", r.getString("remark"));
			out.computeIfAbsent(r.getString("record_id"), k -> new ArrayList<>()).add(h);
			return null;
		}).list();
		return out;
	}

	void event(String id, String at, String by, String action, String remark) {
		db.sql("INSERT INTO record_event(record_id, at, by_name, action, remark) VALUES (:id, CAST(:at AS timestamptz), :by, :a, :r)")
			.param("id", id).param("at", at).param("by", by).param("a", action).param("r", remark == null || remark.isBlank() ? null : remark).update();
	}

	String nextId(String prefix) { return prefix + db.sql("SELECT nextval('display_seq')").query(Long.class).single(); }

	/** Faculty credited on a record: the owner plus internal faculty co-authors and co-investigators (G15). */
	static Set<String> credited(String kind, Map<String, Object> r) {
		Set<String> ids = new LinkedHashSet<>();
		ids.add((String) r.get("facultyId"));
		String list = kind.equals("publications") ? "authors" : kind.equals("grants") || kind.equals("seedMoney") ? "investigators" : null;
		if (list != null) for (Object x : Json.arr(r.get(list))) {
			var a = Json.obj(x);
			if ("Faculty".equals(a.get("kind")) && !Json.str(a.get("code")).isEmpty()) ids.add(Json.str(a.get("code")));
		}
		return ids;
	}

	// ---------- faculty: create, edit, submit, delete ----------

	/** The faculty member's employee code; their profile must be active. */
	String facultyCode(Actor a) {
		if (!a.isFaculty() || a.researcherId() == null) throw forbid("Entries are made by faculty members.");
		var row = db.sql("SELECT employee_id, active FROM researcher WHERE id = :r").param("r", a.researcherId())
			.query((r, n) -> new Object[] { r.getString("employee_id"), r.getBoolean("active") }).optional().orElseThrow(() -> forbid("Your faculty profile is inactive."));
		if (row[0] == null || !(Boolean) row[1]) throw forbid("Your faculty profile is inactive.");
		return (String) row[0];
	}

	/** Creates or edits the caller's entry; submit sends it for approval. Returns the id. */
	/** The date each kind is counted on (dateOf in the website's analytics.ts), with the label used in messages. */
	static final Map<String, String[]> COUNTED_ON = Map.of(
		"grants", new String[] {"appliedDate", "applied date"}, "seedMoney", new String[] {"appliedDate", "applied date"},
		"fdps", new String[] {"fromDate", "start date"}, "conferences", new String[] {"fromDate", "start date"},
		"awards", new String[] {"awardDate", "date received"}, "ipr", new String[] {"filingDate", "filing date"},
		"students", new String[] {"fromDate", "start date"}, "industry", new String[] {"fromDate", "start date"});
	static final List<String> MONTHS = List.of("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec");

	/**
	 * Tenure (2026-12-31): UniRise records only work done while the faculty member is at this institution. An entry
	 * dated before their joining date (set by the Office of Research) is refused. Publications carry only a month, so
	 * a paper from the joining month is accepted. No joining date on file: nothing is refused.
	 */
	void tenure(String kind, String me, Map<String, Object> data) {
		String joined = db.sql("SELECT COALESCE(CAST(joining_date AS text), '') FROM researcher WHERE employee_id = :c").param("c", me).query(String.class).optional().orElse("");
		if (joined.length() < 10) return;
		String date, label;
		if (kind.equals("publications")) {
			long year = Json.num(data.get("year")).longValue();
			if (year <= 0) return;
			int m = MONTHS.indexOf(Json.str(data.get("month")));
			date = String.format("%04d-%02d", year, m < 0 ? 1 : m + 1);
			label = "publication date";
			if (date.compareTo(joined.substring(0, 7)) >= 0) return;
		} else {
			String[] f = COUNTED_ON.get(kind);
			if (f == null) return;
			date = Json.str(data.get(f[0]));
			label = f[1];
			if (date.isEmpty() || date.compareTo(joined) >= 0) return;
		}
		throw invalid("The " + label + " is before you joined this institution on " + dmy(joined) + ". UniRise records only work done while you are here.");
	}

	static String dmy(String iso) { return iso.substring(8, 10) + "/" + iso.substring(5, 7) + "/" + iso.substring(0, 4); }

	public String save(Actor a, String kind, Map<String, Object> input, boolean submit) {
		requireKind(kind);
		String me = facultyCode(a);
		if (!settings.enabled(kind)) throw forbid("This kind of entry is not used at your institution.");
		String id = Json.str(input.get("id"), 40);
		Map<String, Object> existing = id.isEmpty() ? null : one(kind, id).orElse(null);
		if (!id.isEmpty() && (existing == null || !credited(kind, existing).contains(me))) throw notFound("Entry");
		if (existing != null && !me.equals(existing.get("facultyId"))) throw forbid("You can only edit entries you created.");
		if (existing != null && !editable((String) existing.get("status"))) {
			String st = (String) existing.get("status");
			throw forbid(st.equals("Submitted") || st.equals("UnderReview") ? "This entry is with the Office of Research and is locked until it is reviewed." : "This entry is " + st.toLowerCase() + " and can no longer be edited.");
		}
		if (kind.equals("seedMoney") && existing == null && !Json.bool(settings.get().get("seedMoneyWindowOpen"))) throw forbid("The seed money window is closed for this quarter.");

		Map<String, Object> data = sanitize(kind, input);
		tenure(kind, me, data);
		// A file belongs to this institution's uploads only (its key starts with the institution).
		String tenant = in.co.mentoredge.unirise.tenancy.TenantContext.require();
		// A key holds the uploader's user id (tenant/userId/…): attach only your own uploads, or files already on this entry.
		java.util.Set<String> onEntry = existing == null ? java.util.Set.of() : UploadCleanup.keysOf(existing);
		for (Object f : Json.arr(data.get("attachments"))) {
			String key = Json.str(Json.obj(f).get("key"));
			if (!key.startsWith(tenant + "/")) throw invalid("That file belongs to another institution.");
			if (!key.startsWith(tenant + "/" + a.userId() + "/") && !onEntry.contains(key)) throw invalid("That file was uploaded by someone else.");
		}
		// Funding outcomes belong to the Office of Research: keep what is stored.
		if (kind.equals("grants")) for (String k : List.of("outcome", "sanctionDate", "sanctionedAmount", "receivedAmount")) {
			Object def = k.equals("outcome") ? "Applied" : k.equals("sanctionDate") ? "" : (Object) 0L;
			data.put(k, existing == null ? def : existing.getOrDefault(k, def));
		}
		if (kind.equals("seedMoney")) data.put("sanctionedAmount", existing == null ? 0L : existing.getOrDefault("sanctionedAmount", 0L));
		String newId = id.isEmpty() ? nextId(PREFIX.get(kind)) : id;
		String status = submit ? "Submitted" : existing == null ? "Draft" : (String) existing.get("status");
		Map<String, Object> rec = new LinkedHashMap<>(data);
		rec.put("id", newId);
		rec.put("facultyId", me);
		validate(kind, rec, submit);
		Map<String, Object> custom = custom(kind, input.get("custom"), submit);

		String at = now();
		tx.executeWithoutResult(s -> { // the record and its credits are saved together, or not at all
			if (existing == null) {
				db.sql("INSERT INTO record(id, kind, owner, status, data, custom, created_at, updated_at) VALUES (:id, :k, :o, :s, CAST(:d AS jsonb), CAST(:c AS jsonb), CAST(:at AS timestamptz), CAST(:at AS timestamptz))")
					.param("id", newId).param("k", kind).param("o", me).param("s", status).param("d", Json.write(data)).param("c", Json.write(custom)).param("at", at).update();
			} else {
				db.sql("UPDATE record SET status = :s, data = CAST(:d AS jsonb), custom = CAST(:c AS jsonb), updated_at = CAST(:at AS timestamptz), version = version + 1 WHERE id = :id")
					.param("s", status).param("d", Json.write(data)).param("c", Json.write(custom)).param("at", at).param("id", newId).update();
			}
			setCredits(kind, newId, rec);
		});
		if (existing != null) { // files taken off the entry are removed from storage
			var gone = UploadCleanup.keysOf(existing);
			gone.removeAll(UploadCleanup.keysOf(data));
			uploads.forget(gone);
		}
		event(newId, at, a.name(), existing == null ? "Created" : "Edited", null);
		String note = Json.str(input.get("note"), 1000).trim(); // the faculty member's reply to the Office, sent with a (re)submission
		if (submit) {
			boolean again = existing != null && "Rework".equals(existing.get("status"));
			event(newId, at, a.name(), again ? "Resubmitted" : "Submitted", note);
			notifier.office((again ? "Resubmitted: " : "New submission: ") + Notifier.LABEL.get(kind).toLowerCase() + " " + newId,
				a.name() + " " + (again ? "resubmitted " : "submitted ") + Notifier.nameOf(data) + (note.isEmpty() ? "" : ". Reply: " + note), "/approvals?view=awaiting&kind=" + kind);
			decisionMail.submitted(kind, newId, Notifier.nameOf(data), a.name(), again, note);
			if (PublicationChecks.KINDS.contains(kind) && PublicationChecks.checkable(kind, data)) publicationChecks.later(newId);
			webhooks.fire("record.submitted", Json.of("kind", kind, "recordId", newId, "title", titleOf(data), "facultyId", me, "status", "Submitted", "resubmitted", again));
		}
		return newId;
	}

	/**
	 * The institution's own fields on this kind of record (G29), checked against its definitions in the settings:
	 * unknown fields are dropped, values take the field's type, and required fields must be filled in to submit.
	 */
	Map<String, Object> custom(String kind, Object input, boolean submit) {
		Map<String, Object> in = Json.obj(input), out = new LinkedHashMap<>();
		for (Object d : Json.arr(Json.obj(settings.get().get("customFields")).get(kind))) {
			Map<String, Object> def = Json.obj(d);
			String id = Json.str(def.get("id"), 40), label = Json.str(def.get("label"), 80), type = Json.str(def.get("type"), 10);
			Object v = in.get(id), value = switch (type) {
				case "number" -> v instanceof Number || (v instanceof String str && str.matches("-?\\d+(\\.\\d+)?")) ? Json.num(v instanceof String str ? Double.parseDouble(str) : v) : null;
				case "yesno" -> v instanceof Boolean b ? b : null;
				case "date" -> Json.str(v, 10).matches("\\d{4}-\\d{2}-\\d{2}") ? Json.str(v, 10) : null;
				case "choice" -> Json.arr(def.get("options")).contains(v) ? v : null;
				default -> Json.str(v, 500).trim().isEmpty() ? null : Json.str(v, 500).trim();
			};
			if (value != null) out.put(id, value);
			else if (submit && Json.bool(def.get("required"))) throw invalid(label + " is required.");
		}
		return out;
	}

	void setCredits(String kind, String id, Map<String, Object> rec) {
		db.sql("DELETE FROM record_credit WHERE record_id = :id").param("id", id).update();
		for (String f : credited(kind, rec)) db.sql("INSERT INTO record_credit(record_id, faculty) VALUES (:id, :f) ON CONFLICT DO NOTHING").param("id", id).param("f", f).update();
	}

	static boolean editable(String status) { return status.equals("Draft") || status.equals("Rework"); }

	public void delete(Actor a, String kind, String id) {
		requireKind(kind);
		String me = facultyCode(a);
		Map<String, Object> r = one(kind, id).filter(x -> credited(kind, x).contains(me)).orElseThrow(() -> notFound("Entry"));
		if (!me.equals(r.get("facultyId"))) throw forbid("You can only delete your own entries.");
		if (!"Draft".equals(r.get("status"))) throw forbid("Only drafts can be deleted.");
		db.sql("DELETE FROM record WHERE id = :id").param("id", id).update();
		db.sql("DELETE FROM record_event WHERE record_id = :id").param("id", id).update();
		uploads.forget(UploadCleanup.keysOf(r)); // a deleted draft's files go with it
	}

	// ---------- Office of Research: review and outcomes ----------

	static void requireOffice(Actor a) { if (!a.isAdmin()) throw forbid("Only the Office of Research can approve entries."); }

	/** Opening a submitted entry starts its review: Submitted → Under Review. Already under review: no change. */
	public void startReview(Actor a, String kind, String id) {
		requireOffice(a);
		requireKind(kind);
		Map<String, Object> r = one(kind, id).orElseThrow(() -> notFound("Entry"));
		if ("UnderReview".equals(r.get("status"))) return;
		if (!"Submitted".equals(r.get("status"))) throw invalid("Only submitted entries can be reviewed.");
		String at = now();
		db.sql("UPDATE record SET status = 'UnderReview', updated_at = CAST(:at AS timestamptz) WHERE id = :id").param("at", at).param("id", id).update();
		event(id, at, a.name(), "Review started", null);
	}


	/** Approve, request changes to, or reject an entry that is submitted or under review. */
	public void review(Actor a, String kind, String id, String decision, String remark, Object sanctionedAmount) {
		requireOffice(a);
		requireKind(kind);
		if (!DECISIONS.contains(decision)) throw invalid("Unknown decision.");
		Map<String, Object> r = one(kind, id).orElseThrow(() -> notFound("Entry"));
		String status = (String) r.get("status");
		if (!status.equals("Submitted") && !status.equals("UnderReview")) throw invalid("Only submitted entries can be reviewed.");
		String note = Json.str(remark, 1000).trim();
		if (!decision.equals("Approved") && note.isEmpty()) throw invalid("Give a remark so the faculty member knows what to change.");
		String at = now();
		if (status.equals("Submitted")) event(id, at, a.name(), "Review started", null); // every decision passes through review
		if (kind.equals("seedMoney") && decision.equals("Approved") && sanctionedAmount != null && Json.dbl(sanctionedAmount) < 0) throw invalid("Sanctioned amount cannot be negative.");
		tx.executeWithoutResult(s -> { // the decision, its amount and the history entry are recorded together
			if (kind.equals("seedMoney") && decision.equals("Approved") && sanctionedAmount != null) {
				db.sql("UPDATE record SET data = jsonb_set(data, '{sanctionedAmount}', to_jsonb(CAST(:v AS numeric))) WHERE id = :id").param("v", Json.dbl(sanctionedAmount)).param("id", id).update();
			}
			db.sql("UPDATE record SET status = :s, updated_at = CAST(:at AS timestamptz) WHERE id = :id").param("s", decision).param("at", at).param("id", id).update();
			event(id, at, a.name(), decision.equals("Approved") ? "Approved" : decision.equals("Rework") ? "Returned for correction" : "Rejected", note);
		});
		String label = Notifier.LABEL.get(kind), owner = (String) r.get("facultyId");
		notifier.faculty(owner, (decision.equals("Approved") ? "Approved: " : decision.equals("Rework") ? "Changes requested: " : "Not approved: ") + label.toLowerCase() + " " + id,
			Notifier.nameOf(r) + (note.isEmpty() ? "" : " · " + note), decision.equals("Rework") ? "/submissions" : "/submissions");
		decisionMail.decided(owner, kind, id, Notifier.nameOf(r), decision, note);
		webhooks.fire("Approved".equals(decision) ? "record.approved" : "Rework".equals(decision) ? "record.changes_requested" : "record.rejected",
			Json.of("kind", kind, "recordId", id, "title", titleOf(r), "facultyId", owner, "status", decision, "remark", note == null ? "" : note));
	}

	/** Who and what the history shows for a publication accepted by its automatic check (2026-12-15). */
	public static final String AUTO_BY = "Automatic check (Crossref, OpenAlex)", VERIFIED_ACTION = "Verified";

	/**
	 * Accepts a waiting publication whose automatic check verified it (2026-12-15, the user's decision: what Crossref
	 * and OpenAlex confirm needs no Office approval). It becomes Approved, shown as Verified, and reaches management.
	 * Entries the check could not verify stay with the Office. Returns whether it was accepted now.
	 */
	public boolean acceptVerified(String kind, String id) {
		if (!kind.equals("publications")) return false;
		String at = now();
		int changed = db.sql("UPDATE record SET status = 'Approved', updated_at = CAST(:at AS timestamptz) WHERE id = :id AND kind = :k AND status IN ('Submitted', 'UnderReview')")
			.param("at", at).param("id", id).param("k", kind).update();
		if (changed == 0) return false;
		String note = "Crossref and OpenAlex confirm the DOI, title, year, authorship and the institution in the affiliation.";
		event(id, at, AUTO_BY, VERIFIED_ACTION, note);
		Map<String, Object> r = one(kind, id).orElseThrow();
		String owner = (String) r.get("facultyId");
		notifier.faculty(owner, "Verified: " + Notifier.LABEL.get(kind).toLowerCase() + " " + id, Notifier.nameOf(r) + " · " + note, "/submissions");
		decisionMail.decided(owner, kind, id, Notifier.nameOf(r), "Approved", "Verified automatically: " + note);
		webhooks.fire("record.approved", Json.of("kind", kind, "recordId", id, "title", titleOf(r), "facultyId", owner, "status", "Approved", "remark", "", "verifiedAutomatically", true));
		return true;
	}

	/** The funding outcome of an approved grant, recorded by the Office of Research. */
	public void grantOutcome(Actor a, String id, Map<String, Object> patch) {
		requireOffice(a);
		Map<String, Object> g = one("grants", id).orElseThrow(() -> notFound("Grant"));
		if (!"Approved".equals(g.get("status"))) throw invalid("Record the outcome after the grant entry is approved.");
		String outcome = Json.str(patch.get("outcome"));
		if (!GRANT_OUTCOMES.contains(outcome)) throw invalid("Unknown outcome.");
		double sanctioned = Json.dbl(patch.get("sanctionedAmount")), received = Json.dbl(patch.get("receivedAmount"));
		if (received > sanctioned) throw invalid("Received amount cannot exceed the sanctioned amount.");
		String sanctionDate = Json.str(patch.get("sanctionDate"), 10);
		if ((outcome.equals("Ongoing") || outcome.equals("Completed")) && (sanctionDate.isEmpty() || sanctioned <= 0)) throw invalid("Enter the sanction date and the sanctioned amount.");
		if (sanctionDate.compareTo(today()) > 0) throw invalid("The sanction date cannot be in the future.");
		if (sanctioned < 0 || received < 0) throw invalid("Amounts cannot be negative.");
		if (sanctioned > MAX_AMOUNT) throw invalid("The sanctioned amount is too large: the most is ₹1,000 crore.");
		if (!sanctionDate.isEmpty() && (!realDate(sanctionDate) || sanctionDate.compareTo(EARLIEST_YEAR + "-01-01") < 0)) throw invalid("The sanction date must be a real date, from " + EARLIEST_YEAR + " onwards.");
		String applied = Json.str(g.get("appliedDate"));
		if (!sanctionDate.isEmpty() && !applied.isEmpty() && sanctionDate.compareTo(applied) < 0) throw invalid("The sanction date cannot be before the date the grant was applied for.");
		Map<String, Object> data = Json.map(db.sql("SELECT data::text FROM record WHERE id = :id").param("id", id).query(String.class).single());
		data.put("outcome", outcome);
		data.put("sanctionDate", Json.str(patch.get("sanctionDate"), 10));
		data.put("sanctionedAmount", Json.num(patch.get("sanctionedAmount")));
		data.put("receivedAmount", Json.num(patch.get("receivedAmount")));
		String at = now();
		db.sql("UPDATE record SET data = CAST(:d AS jsonb), updated_at = CAST(:at AS timestamptz) WHERE id = :id").param("d", Json.write(data)).param("at", at).param("id", id).update();
		event(id, at, a.name(), "Outcome set to " + outcome, null);
		notifier.faculty((String) g.get("facultyId"), "Funding outcome: grant " + id + " · " + outcome, Notifier.nameOf(g), "/grants");
	}

	// ---------- input cleaning and validation (sanitize and validate in domain.ts) ----------

	static Map<String, Object> sanitize(String kind, Map<String, Object> input) {
		Map<String, Object> out = new LinkedHashMap<>();
		for (var e : SPECS.get(kind).entrySet()) {
			Object v = input.get(e.getKey());
			out.put(e.getKey(), switch (e.getValue()) {
				case "s" -> Json.str(v);
				case "n" -> Json.num(v);
				case "b" -> Json.bool(v);
				case "strings" -> new ArrayList<>(Json.arr(v).stream().limit(50).map(x -> Json.str(x, 300)).filter(x -> !x.isEmpty()).toList());
				case "files" -> files(v);
				case "authors" -> Json.take(v, 100, x -> Json.of("kind", kindOf(x.get("kind")), "code", Json.str(x.get("code"), 40), "name", Json.str(x.get("name"), 200),
					"institution", Json.str(x.get("institution"), 300), "department", Json.str(x.get("department"), 300), "email", Json.str(x.get("email"), 200), "country", Json.str(x.get("country"), 80)));
				default -> Json.take(v, 30, x -> Json.of("kind", kindOf(x.get("kind")), "code", Json.str(x.get("code"), 40), "name", Json.str(x.get("name"), 200),
					"role", List.of("PI", "Co-PI", "Co-I").contains(x.get("role")) ? x.get("role") : "Co-I", "institution", Json.str(x.get("institution"), 300),
					"department", Json.str(x.get("department"), 300), "sharePct", Json.num(x.get("sharePct")), "country", Json.str(x.get("country"), 80)));
			});
		}
		return out;
	}

	private static String kindOf(Object v) { return AUTHOR_KINDS.contains(v) ? (String) v : "External"; }

	/** Where an uploaded file is stored: <institution>/<uploader>/<uuid>/<file name> in the uploads bucket (UploadController). */
	static final java.util.regex.Pattern FILE_KEY = java.util.regex.Pattern.compile("^[a-z][a-z0-9_]{2,30}/[0-9]{1,18}/[0-9a-f-]{36}/[^/\\\\]{1,150}$");

	/** Files attached to a record: which form field, where it is stored, its name and size. Anything else is dropped. */
	static List<Map<String, Object>> files(Object v) {
		List<Map<String, Object>> out = new ArrayList<>();
		for (Object x : Json.arr(v)) {
			if (out.size() >= 30) break;
			Map<String, Object> f = Json.obj(x);
			String key = Json.str(f.get("key"), 400), field = Json.str(f.get("field"), 40);
			if (!FILE_KEY.matcher(key).matches() || !field.matches("^[a-zA-Z]{1,40}$")) continue;
			out.add(Json.of("field", field, "key", key, "name", Json.str(f.get("name"), 150), "size", Json.num(f.get("size"))));
		}
		return out;
	}

	private static void need(Object v, String label) {
		boolean empty = v instanceof String s ? s.isBlank() : v == null || Boolean.FALSE.equals(v) || (v instanceof Number n && n.doubleValue() == 0);
		if (empty) throw invalid(label + " is required.");
	}

	/** Start, end and status of work that runs over time (student collaborations, industry projects). */
	private static void period(Map<String, Object> r, String today) {
		if (!WORK_STATUS.contains(r.get("workStatus"))) throw invalid("Choose the status: Ongoing or Completed.");
		need(r.get("fromDate"), "Start date");
		String from = Json.str(r.get("fromDate")), to = Json.str(r.get("toDate"));
		if (from.compareTo(today) > 0) throw invalid("The start date cannot be in the future.");
		if ("Completed".equals(r.get("workStatus")) && to.isEmpty()) throw invalid("Enter the end date of completed work.");
		if (!to.isEmpty() && to.compareTo(from) < 0) throw invalid("The end date cannot be before the start date.");
		if ("Completed".equals(r.get("workStatus")) && to.compareTo(today) > 0) throw invalid("Completed work cannot end in the future.");
	}

	void validate(String kind, Map<String, Object> r, boolean submit) {
		String today = today(), owner = (String) r.get("facultyId");
		Map<String, Object> limits = Json.obj(settings.get().get("limits"));
		bounds(kind, r);
		switch (kind) {
			case "publications" -> {
				if (!PUB_TYPES.contains(r.get("entryType"))) throw invalid("Choose an entry type.");
				need(r.get("title"), "Title");
				need(r.get("venue"), "Venue");
				long year = Json.num(r.get("year")).longValue();
				if (year > LocalDate.now(INDIA).getYear() || year < 1950) throw invalid("Enter a valid publication year.");
				if (Json.arr(r.get("authors")).stream().noneMatch(x -> owner.equals(Json.obj(x).get("code")))) throw invalid("You must be listed as one of the authors.");
				if (Json.arr(r.get("authors")).stream().anyMatch(x -> Json.str(Json.obj(x).get("name")).isBlank())) throw invalid("Every author needs a name.");
				if ("Journal Article".equals(r.get("entryType"))) {
					need(Json.str(r.get("doi")).trim(), "DOI / Webpage link");
					String issn = Json.str(r.get("issn")).trim();
					if (!issn.isEmpty() && !issn.matches("\\d{7}[\\dXx]")) throw invalid("ISSN must be 8 characters without hyphen or space.");
				}
				double impact = Json.dbl(r.get("impactFactor"));
				if (impact < 0 || impact > MAX_IMPACT_FACTOR) throw invalid("Impact factor must be between 0 and " + (int) MAX_IMPACT_FACTOR + ".");
				if (!Json.str(r.get("doi")).trim().matches("(?i)(|10\\..*|https?://.*)")) throw invalid("Enter a DOI (10.…) or a link that starts with https://."); // no other schemes: the link is rendered as an href
				String doi = Json.str(r.get("doi")).trim().toLowerCase();
				if (!doi.isEmpty()) db.sql("SELECT id FROM record WHERE kind = 'publications' AND id <> :id AND lower(trim(data->>'doi')) = :d").param("id", r.get("id")).param("d", doi).query(String.class).optional()
					.ifPresent(dup -> { throw invalid("This DOI is already entered as " + dup + ". Ask the owner to add you as an author instead."); });
				if (submit && !"Book".equals(r.get("entryType")) && Json.str(r.get("pdfName")).isEmpty() && !Boolean.FALSE.equals(limits.get("pdfRequired"))) throw invalid("Upload the full text before submitting (optional for books).");
			}
			case "grants", "seedMoney" -> {
				need(r.get("title"), "Title");
				if (kind.equals("grants")) {
					need(r.get("unit"), "Grant unit");
					need(r.get("grantType"), "Grant type");
					need(r.get("agency"), "Grant agency");
					need(r.get("appliedDate"), "Grant applied date");
					if (Json.dbl(r.get("appliedAmount")) <= 0) throw invalid("Enter the applied amount.");
					double months = Json.dbl(r.get("durationMonths"));
					if (months < 1 || months > MAX_DURATION_MONTHS || months != Math.rint(months)) throw invalid("Enter the duration in whole months, from 1 to " + MAX_DURATION_MONTHS + ".");
					if (!Profiles.validPhone(Json.str(r.get("contactNumber")))) throw invalid("Enter a valid phone number.");
					if (submit && Json.arr(r.get("enclosures")).isEmpty()) throw invalid("Attach at least the proposal document before submitting.");
				} else need(r.get("abstract"), "Abstract");
				if (Json.str(r.get("appliedDate")).compareTo(today) > 0) throw invalid("Applied date cannot be in the future.");
				double max = Json.dbl(limits.getOrDefault("seedMoneyMax", 500000L));
				if (kind.equals("seedMoney") && (Json.dbl(r.get("requestedAmount")) <= 0 || Json.dbl(r.get("requestedAmount")) > max)) throw invalid("Requested amount must be between ₹1 and ₹" + indian((long) max) + ".");
				List<Object> inv = Json.arr(r.get("investigators"));
				if (inv.stream().noneMatch(x -> owner.equals(Json.obj(x).get("code")))) throw invalid("You must be one of the investigators.");
				if (inv.stream().anyMatch(x -> Json.dbl(Json.obj(x).get("sharePct")) < 0 || Json.dbl(Json.obj(x).get("sharePct")) > 100)) throw invalid("Each investigator's share must be between 0% and 100%.");
				if (Math.abs(inv.stream().mapToDouble(x -> Json.dbl(Json.obj(x).get("sharePct"))).sum() - 100) > 1e-9) throw invalid("Investigator shares must add up to 100%.");
				if (inv.stream().anyMatch(x -> Json.str(Json.obj(x).get("name")).isBlank())) throw invalid("Every investigator needs a name.");
				if (inv.stream().filter(x -> "PI".equals(Json.obj(x).get("role"))).count() != 1) throw invalid("There must be exactly one PI.");
			}
			case "fdps", "conferences" -> {
				need(kind.equals("fdps") ? r.get("title") : r.get("conferenceName"), kind.equals("fdps") ? "Programme title" : "Conference name");
				need(r.get("fromDate"), "From date");
				need(r.get("toDate"), "To date");
				if (Json.str(r.get("toDate")).compareTo(Json.str(r.get("fromDate"))) < 0) throw invalid("To date must be on or after the from date.");
				if (Json.str(r.get("toDate")).compareTo(today) > 0) throw invalid("Enter it after it has taken place.");
				long days = daysInclusive(Json.str(r.get("fromDate")), Json.str(r.get("toDate")));
				if (kind.equals("fdps")) {
					need(r.get("organiser"), "Organising institution");
					if (days > MAX_FDP_DAYS) throw invalid("A programme can last at most a year. Check the dates.");
					double hours = Json.dbl(r.get("hours"));
					if (hours <= 0) throw invalid("Enter the duration in hours.");
					if (hours > days * MAX_HOURS_PER_DAY) throw invalid("More than " + MAX_HOURS_PER_DAY + " hours per day. Check the hours and dates.");
					if (submit && Json.str(r.get("certificateName")).isEmpty()) throw invalid("Upload the certificate before submitting.");
				} else {
					need(r.get("venue"), "Venue");
					if (days > MAX_CONFERENCE_DAYS) throw invalid("A conference can last at most " + MAX_CONFERENCE_DAYS + " days. Check the dates.");
					if (Json.dbl(r.get("participants")) > MAX_COUNT || Json.dbl(r.get("papersPresented")) > MAX_COUNT) throw invalid("The number of participants or papers is too large. Check the numbers.");
					if (CONDUCTED.equals(r.get("participation"))) {
						if (submit && Json.str(r.get("reportName")).isEmpty()) throw invalid("Upload the brochure or event report before submitting.");
					} else {
						String part = Json.str(r.get("participation"));
						if (part.contains("Presented") || part.contains("Invited")) need(Json.str(r.get("paperTitle")).trim(), "Paper / talk title");
						String doi = Json.str(r.get("doi")).trim(); // the published paper's DOI (2026-12-15), checked like a publication's
						if (!doi.isEmpty() && !part.contains("Presented")) throw invalid("A DOI is only for a presented paper or poster.");
						if (!doi.isEmpty() && PublicationLookup.normalize(doi).isEmpty()) throw invalid("Enter the paper’s DOI, such as 10.1109/ICC.2024.1234 (a doi.org link works too).");
						if (!"Institution".equals(r.get("funding")) && Json.dbl(r.get("amountClaimed")) > 0) throw invalid("Only institution-funded participation can claim an amount.");
						if (submit && Json.str(r.get("certificateName")).isEmpty()) throw invalid("Upload the participation certificate before submitting.");
					}
				}
				if (kind.equals("conferences") && CONDUCTED.equals(r.get("participation"))) { // a conference the faculty member conducted
					if (!CONDUCT_ROLES.contains(r.get("organisingRole"))) throw invalid("Choose your role in conducting the conference.");
					if (Json.dbl(r.get("participants")) < 1) throw invalid("Enter the number of participants.");
					if (Json.dbl(r.get("sponsorAmount")) < 0 || Json.dbl(r.get("papersPresented")) < 0) throw invalid("Numbers cannot be negative.");
				}
			}
			case "awards" -> {
				if (!AWARD_CATEGORIES.contains(r.get("category"))) throw invalid("Choose a category.");
				need(r.get("title"), "Name of the honour or award");
				need(r.get("awardedBy"), "Conferred by");
				need(r.get("awardDate"), "Date received");
				if (!LEVELS.contains(r.get("level"))) throw invalid("Choose a level.");
				if (Json.str(r.get("awardDate")).compareTo(today) > 0) throw invalid("Enter an honour after it has been received.");
				if (Json.dbl(r.get("prizeAmount")) < 0) throw invalid("Prize amount cannot be negative.");
				if (submit && Json.str(r.get("certificateName")).isEmpty()) throw invalid("Upload the certificate or letter before submitting.");
				List<Object> photos = Json.arr(r.get("photos"));
				if (photos.size() > AWARD_PHOTOS_MAX) throw invalid("Add at most " + AWARD_PHOTOS_MAX + " photos.");
				if (photos.stream().anyMatch(n -> !Json.str(n).trim().toLowerCase().matches(".+\\.(jpe?g|png|webp)"))) throw invalid("Photos must be JPEG, PNG or WebP images.");
			}
			case "ipr" -> {
				if (!IP_TYPES.contains(r.get("ipType"))) throw invalid("Choose the type of IP.");
				if ("Other".equals(r.get("ipType"))) need(r.get("ipTypeOther"), "The type of IP (other)");
				need(r.get("title"), "Title");
				need(r.get("description"), "Brief description");
				String desc = Json.str(r.get("description")).trim();
				if (!desc.isEmpty() && desc.split("\\s+").length > 50) throw invalid("Keep the brief description to 50 words.");
				if (!IP_STATUSES.contains(r.get("stage"))) throw invalid("Choose the status.");
				need(r.get("applicationNumber"), "Application / registration number");
				need(r.get("filingDate"), "Filing date");
				need(r.get("office"), "Office / country");
				String filed = Json.str(r.get("filingDate")), granted = Json.str(r.get("grantDate"));
				if (filed.compareTo(today) > 0) throw invalid("Enter it after it has been filed.");
				if (!granted.isEmpty() && granted.compareTo(filed) < 0) throw invalid("The grant / registration date cannot be before the filing date.");
				if (granted.compareTo(today) > 0) throw invalid("The grant / registration date cannot be in the future.");
				if (!IP_OWNERS.contains(r.get("owner"))) throw invalid("Choose the registered owner / applicant.");
				if ("Other".equals(r.get("owner"))) need(r.get("ownerOther"), "The registered owner / applicant (other)");
				if (Json.bool(r.get("licensed"))) need(r.get("licensee"), "Partner name");
				db.sql("SELECT id FROM record WHERE kind = 'ipr' AND id <> :id AND lower(trim(data->>'applicationNumber')) = :n").param("id", r.get("id")).param("n", Json.str(r.get("applicationNumber")).trim().toLowerCase())
					.query(String.class).optional().ifPresent(dup -> { throw invalid("This application / registration number is already entered as " + dup + "."); });
				if (submit && Json.str(r.get("documentName")).isEmpty()) throw invalid("Attach the filing receipt or registration certificate before submitting.");
				if (submit && !Json.bool(r.get("declared"))) throw invalid("Confirm the declaration before submitting.");
			}
			case "students" -> {
				need(r.get("studentName"), "Student name");
				if (!STUDENT_DEGREES.contains(r.get("degree"))) throw invalid("Choose the student's degree.");
				if (!STUDENT_COLLAB_TYPES.contains(r.get("collaborationType"))) throw invalid("Choose the kind of collaboration.");
				if (!STUDENT_ROLES.contains(r.get("role"))) throw invalid("Choose your role.");
				need(r.get("title"), "Project / thesis title");
				period(r, today);
			}
			case "industry" -> {
				need(r.get("company"), "Company / organisation");
				if (!INDUSTRY_PROJECT_TYPES.contains(r.get("projectType"))) throw invalid("Choose the type of project.");
				need(r.get("title"), "Project title");
				if (!INDUSTRY_ROLES.contains(r.get("role"))) throw invalid("Choose your role.");
				if (Json.dbl(r.get("amount")) < 0) throw invalid("Project value cannot be negative.");
				period(r, today);
				if (submit && Json.str(r.get("agreementName")).isEmpty()) throw invalid("Attach the MoU, work order or agreement before submitting.");
			}
			default -> throw new RuleException(HttpStatus.NOT_FOUND, "Entry type not found.");
		}
	}
}
