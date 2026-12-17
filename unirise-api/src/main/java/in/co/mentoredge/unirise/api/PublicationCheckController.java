package in.co.mentoredge.unirise.api;

import static in.co.mentoredge.unirise.api.RuleException.forbid;
import static in.co.mentoredge.unirise.api.RuleException.invalid;

import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

/**
 * Publications filled in and checked from Crossref and OpenAlex (2026-12-14): a DOI lookup for the faculty form, and
 * for the Office of Research the check results, checking again, and approving the entries that passed every check.
 * Approving stays the Office's own action; nothing is approved without it.
 * 2026-12-15: conference papers are checked the same way; faculty see the checks of the entries they made and can
 * check one (a draft too) before submitting; and faculty with an ORCID get the list of their papers that OpenAlex
 * knows and UniRise doesn't yet, to add as drafts.
 */
@RestController
public class PublicationCheckController {
	private static final int LOOKUPS_PER_MINUTE = 30;
	private final AccessService access;
	private final PublicationLookup lookup;
	private final PublicationChecks checks;
	private final Records records;
	private final AdminLog log;
	private final Map<String, Deque<Long>> recent = new ConcurrentHashMap<>();
	private final Researchers researchers;
	@org.springframework.beans.factory.annotation.Autowired private Citations citations;

	/** A faculty member's ORCID, by employee code. */
	@org.springframework.stereotype.Component
	static class Researchers {
		private final org.springframework.jdbc.core.simple.JdbcClient db;
		Researchers(@org.springframework.beans.factory.annotation.Qualifier("tenantJdbc") org.springframework.jdbc.core.simple.JdbcClient db) { this.db = db; }
		String orcidOf(String code) {
			return PublicationLookup.orcid(db.sql("SELECT coalesce(orcid, '') FROM researcher WHERE employee_id = :c").param("c", code).query(String.class).optional().orElse(""));
		}
	}

	public PublicationCheckController(AccessService access, PublicationLookup lookup, PublicationChecks checks, Records records, AdminLog log, Researchers researchers) {
		this.researchers = researchers;
		this.access = access;
		this.lookup = lookup;
		this.checks = checks;
		this.records = records;
		this.log = log;
	}

	/** A paper's details from its DOI, to fill in the publication form. Faculty and the Office only. */
	@GetMapping("/api/doi-lookup")
	Map<String, Object> lookup(@RequestParam String doi, HttpServletRequest req) {
		Actor a = access.actor(req);
		if (!a.isFaculty() && !a.isAdmin()) throw forbid("Only faculty and the Office of Research look up publications.");
		throttle(String.valueOf(a.userId()));
		String d = PublicationLookup.normalize(doi);
		if (d.isEmpty()) throw invalid("Enter a DOI such as 10.1038/nature14539 (a doi.org link works too).");
		try {
			var f = lookup.lookup(d);
			if (f.isEmpty()) return Json.of("found", false, "doi", d);
			var p = f.get();
			return Json.of("found", true, "doi", p.doi(), "entryType", p.entryType(), "title", p.title(), "venue", p.venue(), "year", p.year(), "month", p.month(),
				"issn", p.issns().isEmpty() ? "" : p.issns().get(0), "openAccess", p.openAccess(), "publisher", p.publisher(), "sources", p.sources(),
				"event", Json.of("name", p.event().name(), "place", p.event().place(), "from", p.event().from(), "to", p.event().to()),
				"authors", p.authors().stream().map(x -> Json.of("name", x.name(), "orcid", x.orcid(), "institution", x.institutions().isEmpty() ? "" : x.institutions().get(0), "country", x.country())).toList());
		} catch (PublicationLookup.Unavailable e) {
			throw new RuleException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage());
		}
	}

	private Actor office(HttpServletRequest req, String kind) {
		Actor a = access.actor(req);
		Records.requireOffice(a);
		if (!PublicationChecks.KINDS.contains(kind)) throw RuleException.notFound("Check");
		return a;
	}

	/** The stored checks of publications or conference papers, by entry id. */
	@GetMapping("/api/office/approvals/{kind}/checks")
	Map<String, Object> all(@PathVariable String kind, HttpServletRequest req) {
		office(req, kind);
		return checks.all(kind);
	}

	/** Checks one entry again now. */
	@PostMapping("/api/office/approvals/{kind}/{id}/check")
	Map<String, Object> checkNow(@PathVariable String kind, @PathVariable String id, HttpServletRequest req) {
		office(req, kind);
		if (records.one(kind, id).isEmpty()) throw RuleException.notFound("Entry");
		return checks.run(id).orElseThrow(() -> RuleException.notFound("Entry"));
	}

	/** Checks, in the background, every waiting entry of this kind without an up-to-date check. */
	@PostMapping("/api/office/approvals/{kind}/check-pending")
	Map<String, Object> checkPending(@PathVariable String kind, HttpServletRequest req) {
		office(req, kind);
		return Json.of("queued", checks.checkPending(kind));
	}

	/** Counts every publication's citations again now (they are refreshed daily anyway). */
	@PostMapping("/api/office/citations/refresh")
	Map<String, Object> refreshCitations(HttpServletRequest req) {
		Records.requireOffice(access.actor(req));
		throttle("citations");
		try { return citations.refresh(); }
		catch (PublicationLookup.Unavailable e) { throw new RuleException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage()); }
	}

	// ---------- faculty ----------

	/** The checks of the publications and conference papers the faculty member entered, by entry id. */
	@GetMapping("/api/my/checks")
	Map<String, Object> mine(HttpServletRequest req) {
		return checks.ofOwner(records.facultyCode(access.actor(req)));
	}

	/** Checks one of the faculty member's own entries now, a draft too, so they can correct it before submitting. */
	@PostMapping("/api/my/checks/{id}")
	Map<String, Object> checkMine(@PathVariable String id, HttpServletRequest req) {
		Actor a = access.actor(req);
		String me = records.facultyCode(a);
		var r = PublicationChecks.KINDS.stream().map(k -> records.one(k, id).map(x -> Map.entry(k, x))).flatMap(java.util.Optional::stream).findFirst();
		if (r.isEmpty() || !me.equals(r.get().getValue().get("facultyId"))) throw RuleException.notFound("Entry");
		if (!PublicationChecks.checkable(r.get().getKey(), r.get().getValue())) throw invalid("Enter the paper’s DOI first.");
		throttle(String.valueOf(a.userId()));
		return checks.run(id).orElseThrow(() -> RuleException.notFound("Entry"));
	}

	/**
	 * The faculty member's papers that OpenAlex lists under their ORCID (with a DOI), each marked: already in UniRise
	 * and credited to them ("yours"), entered by a colleague without them as an author ("colleague", with that entry's
	 * id), or not yet in UniRise ("new"). Only the ORCID is sent to OpenAlex.
	 */
	@GetMapping("/api/my/publication-suggestions")
	Map<String, Object> suggestions(HttpServletRequest req) {
		Actor a = access.actor(req);
		String me = records.facultyCode(a);
		String orcid = researchers.orcidOf(me);
		if (orcid.isEmpty()) return Json.of("orcid", "", "works", List.of());
		throttle(String.valueOf(a.userId()));
		List<PublicationLookup.Work> works;
		try { works = lookup.worksByOrcid(orcid); } catch (PublicationLookup.Unavailable e) { throw new RuleException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage()); }
		Map<String, Map<String, Object>> byDoi = new java.util.HashMap<>();
		for (var r : records.all("publications")) {
			String d = PublicationLookup.normalize(Json.str(r.get("doi")));
			if (!d.isEmpty()) byDoi.putIfAbsent(d, r);
		}
		List<Map<String, Object>> out = new ArrayList<>();
		for (var w : works) {
			var r = byDoi.get(w.doi());
			String status = r == null ? "new" : Records.credited("publications", r).contains(me) ? "yours" : "colleague";
			out.add(Json.of("doi", w.doi(), "title", w.title(), "year", w.year(), "entryType", w.entryType(), "venue", w.venue(), "status", status,
				"entryId", r == null ? "" : r.get("id"), "entryStatus", r == null || status.equals("colleague") ? "" : r.get("status")));
		}
		return Json.of("orcid", orcid, "works", out);
	}

	/**
	 * The Office approves, in one step, the entries it chose from those that passed every check. Each one is approved
	 * only if it is still waiting and its check is Verified for the entry as it stands; the rest are skipped.
	 */
	@PostMapping("/api/office/approvals/{kind}/approve-verified")
	Map<String, Object> approveVerified(@PathVariable String kind, @RequestBody Map<String, Object> body, HttpServletRequest req) {
		Actor a = office(req, kind);
		List<Object> ids = Json.arr(body.get("ids"));
		if (ids.isEmpty() || ids.size() > 200) throw invalid("Choose between 1 and 200 publications.");
		List<String> approved = new ArrayList<>(), skipped = new ArrayList<>();
		for (Object o : ids) {
			String id = Json.str(o, 40);
			var r = records.one(kind, id);
			boolean waiting = r.isPresent() && List.of("Submitted", "UnderReview").contains(r.get().get("status"));
			if (!waiting || !checks.verifiedNow(kind, id)) { skipped.add(id); continue; }
			records.review(a, kind, id, "Approved", "", null);
			log.record(a, "Entry approved", id, kind);
			approved.add(id);
		}
		return Json.of("approved", approved, "skipped", skipped);
	}

	private void throttle(String user) {
		long now = System.currentTimeMillis();
		Deque<Long> q = recent.computeIfAbsent(user, k -> new ArrayDeque<>());
		synchronized (q) {
			while (!q.isEmpty() && now - q.peekFirst() > 60_000) q.pollFirst();
			if (q.size() >= LOOKUPS_PER_MINUTE) throw new RuleException(HttpStatus.TOO_MANY_REQUESTS, "Too many look-ups in a minute. Wait a moment and try again.");
			q.addLast(now);
		}
	}
}
