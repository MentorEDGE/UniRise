package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.tenancy.Provisioner;
import in.co.mentoredge.unirise.tenancy.TenantContext;
import in.co.mentoredge.unirise.tenancy.TenantDirectory;
import jakarta.servlet.http.HttpServletRequest;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

/**
 * Links to other systems (2026-12-01). See rms-docs/INTEGRATION_API.md.
 * <ul>
 * <li>The Office of Research (signed in, not with a key) manages integration keys and the webhook:
 * {@code /api/office/integrations/**}. A key is shown once; only its hash is stored.</li>
 * <li>An institution's system, with a key, reads faculty and approved records ({@code GET /api/integration/faculty},
 * {@code GET /api/integration/records}) and, with a sync key, keeps faculty profiles in step with its HR records
 * ({@code PUT /api/integration/faculty}).</li>
 * </ul>
 */
@RestController
@RequestMapping("/api")
public class IntegrationController {
	static final int MAX_PEOPLE = 2000, MAX_RECORDS = 1000;

	private final JdbcClient control, db;
	private final TenantDirectory directory;
	private final AccessService access;
	private final AdminLog log;
	@Autowired private Webhooks webhooks;
	@Autowired private Profiles profiles;
	@Autowired private Records records;
	@Autowired private InstitutionSettings settings;
	@Autowired private UserController users;
	@Autowired private InstitutionController institution;

	public IntegrationController(@Qualifier("controlJdbc") JdbcClient control, @Qualifier("tenantJdbc") JdbcClient db, TenantDirectory directory, AccessService access, AdminLog log) {
		this.control = control;
		this.db = db;
		this.directory = directory;
		this.access = access;
		this.log = log;
	}

	private long institutionId() { return directory.bySlug(TenantContext.require()).orElseThrow().id(); }

	/** The Office of Research, signed in: keys cannot manage keys or the webhook. */
	private Actor office(HttpServletRequest req) {
		Actor a = access.actor(req);
		if (a.service() || !Actor.OFFICE.equals(a.role())) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only the Office of Research can do this.");
		return a;
	}

	// ---------- the Office: keys and webhook ----------

	@GetMapping("/office/integrations")
	Map<String, Object> overview(HttpServletRequest req) {
		office(req);
		long i = institutionId();
		var keys = control.sql("SELECT id, name, scope, created_at, created_by, last_used_at FROM institution_credential WHERE institution_id = :i AND revoked_at IS NULL ORDER BY id")
			.param("i", i).query((r, n) -> Json.of("id", String.valueOf(r.getLong(1)), "name", r.getString(2), "scope", r.getString(3), "createdAt", r.getTimestamp(4).toInstant().toString(),
				"createdBy", Objects.toString(r.getString(5), ""), "lastUsedAt", r.getTimestamp(6) == null ? null : r.getTimestamp(6).toInstant().toString())).list();
		var hook = webhooks.hook(i).map(h -> (Object) Json.of("url", h.url(), "events", h.events(), "enabled", h.enabled())).orElse(null);
		var deliveries = control.sql("SELECT delivery_id, event, attempt, status_code, error, at FROM webhook_delivery WHERE institution_id = :i ORDER BY id DESC LIMIT 25")
			.param("i", i).query((r, n) -> Json.of("id", r.getString(1), "event", r.getString(2), "attempt", r.getInt(3), "statusCode", r.getObject(4), "error", r.getString(5),
				"at", r.getTimestamp(6).toInstant().toString())).list();
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("keys", keys);
		out.put("webhook", hook);
		out.put("deliveries", deliveries);
		out.put("events", Webhooks.EVENTS);
		return out;
	}

	public record NewKey(String name, String scope) {}

	/** A new key for one of the institution's systems; the key itself is in this answer only. */
	@PostMapping("/office/integrations/keys")
	Map<String, Object> newKey(@RequestBody(required = false) NewKey b, HttpServletRequest req) {
		Actor a = office(req);
		String name = b == null || b.name() == null ? "" : InstitutionSender.oneLine(b.name());
		if (name.isEmpty() || name.length() > 80) throw RuleException.invalid("Name the system the key is for, for example HR system (at most 80 characters).");
		String scope = b.scope() == null ? "" : b.scope();
		if (!scope.equals("read") && !scope.equals("sync")) throw RuleException.invalid("Choose what the key may do: read, or read and sync faculty.");
		long i = institutionId();
		if (control.sql("SELECT count(*) FROM institution_credential WHERE institution_id = :i AND revoked_at IS NULL").param("i", i).query(Long.class).single() >= 20)
			throw RuleException.invalid("At most 20 keys. Revoke one you no longer use first.");
		String key = "ur_" + Provisioner.randomHex(24);
		long id = control.sql("INSERT INTO institution_credential(institution_id, key_hash, name, scope, created_by) VALUES (:i, :h, :n, :s, :by) RETURNING id")
			.param("i", i).param("h", Provisioner.hash(key)).param("n", name).param("s", scope).param("by", a.name()).query(Long.class).single();
		log.record(a, "Integration key created", name, scope.equals("read") ? "read only" : "read and sync faculty");
		return Json.of("id", String.valueOf(id), "key", key);
	}

	@PostMapping("/office/integrations/keys/{id}/revoke")
	Map<String, Object> revokeKey(@PathVariable long id, HttpServletRequest req) {
		Actor a = office(req);
		var name = control.sql("SELECT name FROM institution_credential WHERE id = :id AND institution_id = :i AND revoked_at IS NULL AND scope <> 'full'")
			.param("id", id).param("i", institutionId()).query(String.class).optional()
			.orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "No such key (the institution's main service key is managed by the UniRise team)."));
		control.sql("UPDATE institution_credential SET revoked_at = now() WHERE id = :id").param("id", id).update();
		log.record(a, "Integration key revoked", name, null);
		return Map.of("ok", true);
	}

	public record HookIn(String url, List<String> events, Boolean enabled, Boolean newSecret) {}

	/** Sets the webhook. The secret is answered when the webhook is first made or a new one is asked for. */
	@PutMapping("/office/integrations/webhook")
	Map<String, Object> saveHook(@RequestBody(required = false) HookIn b, HttpServletRequest req) {
		Actor a = office(req);
		if (b == null) throw RuleException.invalid("Enter the address.");
		String why = webhooks.problem(b.url());
		if (why != null) throw RuleException.invalid(why);
		List<String> events = new ArrayList<>();
		for (String e : b.events() == null ? List.<String>of() : b.events()) if (Webhooks.EVENTS.contains(e) && !events.contains(e)) events.add(e);
		if (events.isEmpty()) throw RuleException.invalid("Choose at least one event.");
		long i = institutionId();
		var current = webhooks.hook(i);
		String secret = current.isEmpty() || Boolean.TRUE.equals(b.newSecret()) ? "whsec_" + Provisioner.randomHex(24) : current.get().secret();
		control.sql("""
			INSERT INTO institution_webhook(institution_id, url, secret, events, enabled) VALUES (:i, :u, :s, CAST(:e AS jsonb), :on)
			ON CONFLICT (institution_id) DO UPDATE SET url = :u, secret = :s, events = CAST(:e AS jsonb), enabled = :on, updated_at = now()""")
			.param("i", i).param("u", b.url().trim()).param("s", secret).param("e", Json.write(events)).param("on", !Boolean.FALSE.equals(b.enabled())).update();
		log.record(a, current.isEmpty() ? "Webhook set" : "Webhook changed", b.url().trim(), String.join(", ", events));
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("ok", true);
		if (current.isEmpty() || Boolean.TRUE.equals(b.newSecret())) out.put("secret", secret);
		return out;
	}

	@DeleteMapping("/office/integrations/webhook")
	Map<String, Object> deleteHook(HttpServletRequest req) {
		Actor a = office(req);
		control.sql("DELETE FROM institution_webhook WHERE institution_id = :i").param("i", institutionId()).update();
		log.record(a, "Webhook removed", null, null);
		return Map.of("ok", true);
	}

	@PostMapping("/office/integrations/webhook/test")
	Map<String, Object> testHook(HttpServletRequest req) {
		office(req);
		return webhooks.ping(institutionId(), TenantContext.require());
	}

	// ---------- the institution's systems, with a key ----------

	private Actor key(HttpServletRequest req) {
		Actor a = access.actor(req);
		if (!a.service()) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Use an integration key (X-API-Key) for these endpoints.");
		return a;
	}

	/** Every faculty profile's official details, current and former. */
	@GetMapping("/integration/faculty")
	Map<String, Object> faculty(HttpServletRequest req) {
		key(req);
		return Json.of("faculty", profiles.faculty());
	}

	/**
	 * Records changed since a moment, oldest change first, at most 1000 per call: approved ones by default. Page through
	 * with the last record's updatedAt as the next since.
	 */
	@GetMapping("/integration/records")
	Map<String, Object> changedRecords(@RequestParam String kind, @RequestParam(required = false) String since, @RequestParam(required = false) String status, HttpServletRequest req) {
		key(req);
		if (!Records.KINDS.contains(kind)) throw RuleException.invalid("kind must be one of " + String.join(", ", Records.KINDS) + ".");
		String st = status == null || status.isBlank() ? "Approved" : status;
		if (!List.of("Approved", "Submitted", "UnderReview", "Rework", "Rejected", "any").contains(st)) throw RuleException.invalid("status must be Approved, Submitted, UnderReview, Rework, Rejected or any.");
		Instant from;
		try { from = since == null || since.isBlank() ? Instant.EPOCH : Instant.parse(since); } catch (RuntimeException e) { throw RuleException.invalid("since must be a time like 2026-11-01T00:00:00Z."); }
		var rows = records.changedSince(kind, st.equals("any") ? null : st, Timestamp.from(from), MAX_RECORDS);
		return Json.of("kind", kind, "status", st, "records", rows, "more", rows.size() == MAX_RECORDS);
	}

	public record SyncIn(List<Map<String, Object>> faculty, Boolean dryRun, Boolean createAccounts, Boolean invite) {}

	/**
	 * Keeps faculty profiles in step with the institution's HR records, matched by employee code: changed official details
	 * are updated, someone marked inactive becomes former faculty, and (with createAccounts) someone new gets a faculty
	 * account and profile. dryRun reports what would change without changing anything.
	 */
	@PutMapping("/integration/faculty")
	Map<String, Object> sync(@RequestBody(required = false) SyncIn b, HttpServletRequest req) {
		Actor a = key(req);
		if (!"sync".equals(req.getAttribute("keyScope")) && !"full".equals(req.getAttribute("keyScope"))) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This key may only read.");
		if (b == null || b.faculty() == null || b.faculty().isEmpty()) throw RuleException.invalid("Send a faculty list.");
		if (b.faculty().size() > MAX_PEOPLE) throw RuleException.invalid("At most " + MAX_PEOPLE + " people per call.");
		boolean dry = Boolean.TRUE.equals(b.dryRun());
		Map<String, Map<String, Object>> current = new LinkedHashMap<>();
		for (var f : profiles.faculty()) current.put(((String) f.get("id")).toLowerCase(), f);
		List<String> departments = settings.departments();
		List<Map<String, Object>> results = new ArrayList<>();
		Map<String, Integer> counts = new LinkedHashMap<>(Map.of("created", 0, "updated", 0, "unchanged", 0, "missing", 0, "error", 0));
		for (var row : b.faculty()) {
			String code = Json.str(row.get("employeeCode"), 20).trim();
			Map<String, Object> res = new LinkedHashMap<>();
			res.put("employeeCode", code);
			try {
				if (!code.matches("[A-Za-z0-9-]{3,20}")) throw RuleException.invalid("employeeCode must be 3-20 letters, digits or hyphens.");
				String dept = Json.str(row.get("department"), 200).trim();
				String canonical = dept.isEmpty() ? null : departments.stream().filter(d -> d.equalsIgnoreCase(dept)).findFirst()
					.orElseThrow(() -> RuleException.invalid("Unknown department “" + dept + "”. Add it in UniRise first (Institution & Departments)."));
				var have = current.get(code.toLowerCase());
				if (have == null) {
					if (Boolean.FALSE.equals(row.get("active"))) { res.put("result", "unchanged"); res.put("note", "Not in UniRise and inactive: nothing to do."); }
					else if (!Boolean.TRUE.equals(b.createAccounts())) { res.put("result", "missing"); res.put("note", "No faculty profile with this employee code. Send createAccounts: true to create it."); }
					else {
						String name = Json.str(row.get("name"), 200).trim(), email = Json.str(row.get("email"), 200).trim();
						if (name.isEmpty() || email.isEmpty() || canonical == null) throw RuleException.invalid("A new faculty member needs name, email and department.");
						if (!dry) {
							var made = users.create(new UserController.NewUser("faculty", Json.str(row.get("title"), 10), name, email, code, canonical, Json.str(row.get("designation"), 100), "active", Boolean.TRUE.equals(b.invite()), Json.str(row.get("joiningDate"), 10)), req);
							if (made.getStatusCode().value() != 200) throw RuleException.invalid(String.valueOf(((Map<?, ?>) made.getBody()).get("error")));
							res.put("invited", Boolean.TRUE.equals(((Map<?, ?>) made.getBody()).get("invited")));
						}
						res.put("result", "created");
					}
				} else {
					Map<String, Object> next = new LinkedHashMap<>(have);
					List<String> changed = new ArrayList<>();
					for (String f : List.of("name", "email", "designation", "title", "joiningDate")) {
						if (!row.containsKey(f)) continue;
						String v = Json.str(row.get(f), f.equals("name") || f.equals("email") ? 200 : 100).trim();
						if (!v.equals(Objects.toString(have.get(f), ""))) { next.put(f, v); changed.add(f); }
					}
					if (canonical != null && !canonical.equals(have.get("department"))) { next.put("department", canonical); changed.add("department"); }
					if (row.containsKey("active") && !Objects.equals(row.get("active"), have.get("active"))) {
						boolean on = !Boolean.FALSE.equals(row.get("active"));
						next.put("active", on);
						if (!on) {
							next.put("exitReason", row.getOrDefault("exitReason", "Other"));
							next.put("exitDate", row.getOrDefault("exitDate", Records.today()));
						}
						changed.add(on ? "restored" : "left");
					}
					if (changed.isEmpty()) res.put("result", "unchanged");
					else {
						if (!dry) institution.saveFaculty((String) have.get("id"), next, req);
						res.put("result", "updated");
						res.put("changed", changed);
					}
				}
			} catch (RuleException | ResponseStatusException e) {
				res.put("result", "error");
				res.put("note", e instanceof ResponseStatusException rs ? rs.getReason() : e.getMessage());
			}
			counts.merge((String) res.get("result"), 1, Integer::sum);
			results.add(res);
		}
		if (!dry) log.record(a, "Faculty synced from another system", null, counts.toString());
		return Json.of("dryRun", dry, "summary", counts, "results", results);
	}
}
