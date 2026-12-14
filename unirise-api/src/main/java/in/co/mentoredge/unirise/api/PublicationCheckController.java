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

	public PublicationCheckController(AccessService access, PublicationLookup lookup, PublicationChecks checks, Records records, AdminLog log) {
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
				"authors", p.authors().stream().map(x -> Json.of("name", x.name(), "orcid", x.orcid(), "institution", x.institutions().isEmpty() ? "" : x.institutions().get(0), "country", x.country())).toList());
		} catch (PublicationLookup.Unavailable e) {
			throw new RuleException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage());
		}
	}

	private Actor office(HttpServletRequest req) {
		Actor a = access.actor(req);
		Records.requireOffice(a);
		return a;
	}

	/** The stored checks, by publication id. */
	@GetMapping("/api/office/approvals/publications/checks")
	Map<String, Object> all(HttpServletRequest req) {
		office(req);
		return checks.all();
	}

	/** Checks one publication again now. */
	@PostMapping("/api/office/approvals/publications/{id}/check")
	Map<String, Object> checkNow(@PathVariable String id, HttpServletRequest req) {
		office(req);
		return checks.run(id).orElseThrow(() -> RuleException.notFound("Publication"));
	}

	/** Checks, in the background, every waiting publication without an up-to-date check. */
	@PostMapping("/api/office/approvals/publications/check-pending")
	Map<String, Object> checkPending(HttpServletRequest req) {
		office(req);
		return Json.of("queued", checks.checkPending());
	}

	/**
	 * The Office approves, in one step, the publications it chose from those that passed every check. Each one is
	 * approved only if it is still waiting and its check is Verified for the entry as it stands; the rest are skipped.
	 */
	@PostMapping("/api/office/approvals/publications/approve-verified")
	Map<String, Object> approveVerified(@RequestBody Map<String, Object> body, HttpServletRequest req) {
		Actor a = office(req);
		List<Object> ids = Json.arr(body.get("ids"));
		if (ids.isEmpty() || ids.size() > 200) throw invalid("Choose between 1 and 200 publications.");
		List<String> approved = new ArrayList<>(), skipped = new ArrayList<>();
		for (Object o : ids) {
			String id = Json.str(o, 40);
			var r = records.one("publications", id);
			boolean waiting = r.isPresent() && List.of("Submitted", "UnderReview").contains(r.get().get("status"));
			if (!waiting || !checks.verifiedNow(id)) { skipped.add(id); continue; }
			records.review(a, "publications", id, "Approved", "", null);
			log.record(a, "Entry approved", id, "publications");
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
