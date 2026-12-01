package in.co.mentoredge.unirise.api;

import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

/**
 * Endorsement by a Head of Department or Dean before the Office of Research's approval (2026-12-01). See
 * {@link Records#pendingEndorsement}. Only the person a step waits for sees and acts on it.
 */
@RestController
@RequestMapping("/api/endorsements")
public class EndorsementController {
	private final Records records;
	private final AccessService access;

	public EndorsementController(Records records, AccessService access) {
		this.records = records;
		this.access = access;
	}

	/** Entries waiting for the signed-in person's endorsement. */
	@GetMapping
	Map<String, Object> queue(HttpServletRequest req) { return Json.of("entries", records.endorsementQueue(access.actor(req))); }

	public record Decision(String decision, String remark) {}

	/** decision: Endorse (it moves on) or Return (back to the faculty member, with a remark). */
	@PostMapping("/{kind}/{id}")
	Map<String, Object> decide(@PathVariable String kind, @PathVariable String id, @RequestBody(required = false) Decision b, HttpServletRequest req) {
		records.endorse(access.actor(req), kind, id, b == null ? null : b.decision(), b == null ? null : b.remark());
		return Map.of("ok", true);
	}
}
