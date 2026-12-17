package in.co.mentoredge.unirise;

import static in.co.mentoredge.unirise.TestApi.field;
import static org.junit.jupiter.api.Assertions.*;

import in.co.mentoredge.unirise.TestApi.Caller;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Phases 3 to 5 against the sample data (rdms-web/scripts/export-demo.ts --small): the cases of rdms-web/server/api.test.ts
 * plus the rules added since (Under Review, resubmission replies, former faculty, Follow me links, Ph.D. counts, ETag).
 * Same requests and responses as the prototype server. Needs Docker.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false" })
class InstitutionApiTest {
	static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:16");
	static final JsonMapper JSON = JsonMapper.builder().build();
	static Caller abcKey;
	static boolean loaded;

	@DynamicPropertySource
	static void props(DynamicPropertyRegistry r) {
		PG.start();
		r.add("app.control.url", PG::getJdbcUrl);
		r.add("app.control.user", PG::getUsername);
		r.add("app.control.password", PG::getPassword);
		r.add("app.tenants.host", PG::getHost);
		r.add("app.tenants.port", () -> PG.getMappedPort(5432));
	}

	@Value("${local.server.port}") int port;
	TestApi api;

	synchronized void setup() throws Exception {
		api = new TestApi(port);
		if (loaded) return;
		List<?> institutions = JSON.readValue(Files.readString(Path.of("src/test/resources/demo-small.json")), List.class);
		for (Object o : institutions) {
			Map<?, ?> inst = (Map<?, ?>) o;
			var created = api.provision((String) inst.get("slug"), null);
			if (inst.get("slug").equals("abc")) abcKey = TestApi.key(created);
			var r = TestApi.HTTP.send(HttpRequest.newBuilder(URI.create(api.url("/api/platform/tenants/" + inst.get("slug") + "/demo-data"))).header("X-Admin-Key", TestApi.OPERATOR)
				.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(Map.of("db", inst.get("db"), "accounts", inst.get("accounts"))))).build(),
				HttpResponse.BodyHandlers.ofString());
			assertEquals(200, r.statusCode(), r.body());
		}
		loaded = true;
	}

	Caller office() throws Exception { return api.signIn("office@abc.edu.in", "Office@1234"); }

	Caller director() throws Exception { return api.signIn("director@abc.edu.in", "Admin@1234"); }

	Caller faculty(String letter) throws Exception { return api.signIn("faculty." + letter + "@abc.edu.in", "Faculty@123"); }

	@SuppressWarnings("unchecked")
	Map<String, Object> data(Caller c) throws Exception {
		var r = api.call("GET", "/api/data", c, null);
		assertEquals(200, r.statusCode(), r.body());
		return JSON.readValue(r.body(), Map.class);
	}

	@SuppressWarnings("unchecked")
	static List<Map<String, Object>> list(Map<String, Object> d, String k) { return (List<Map<String, Object>>) d.get(k); }

	static final List<String> KINDS = List.of("publications", "grants", "seedMoney", "fdps", "conferences", "awards", "ipr", "students", "industry");

	static String fdp(String title) {
		return "{\"record\":{\"role\":\"Attended\",\"programmeType\":\"FDP\",\"title\":\"" + title + "\",\"organiser\":\"NPTEL\",\"mode\":\"Online\",\"level\":\"National\",\"fromDate\":\"2026-07-01\",\"toDate\":\"2026-07-02\",\"hours\":12,\"certificateName\":\"c.pdf\"},\"submit\":true}";
	}

	@Test
	void eachRoleGetsItsSliceAndInstitutionsStaySeparate() throws Exception {
		setup();
		var all = data(office());
		var mgmt = data(director());
		var me = data(faculty("b"));
		// management: approved records only, current faculty only, no review comments, no pending profile updates
		for (String k : KINDS) for (var r : list(mgmt, k)) {
			assertEquals("Approved", r.get("status"));
			assertTrue(((List<?>) r.get("history")).stream().noneMatch(h -> ((Map<?, ?>) h).containsKey("remark")), k);
		}
		assertTrue(list(all, "publications").stream().anyMatch(r -> !"Approved".equals(r.get("status"))));
		assertTrue(list(mgmt, "faculty").stream().allMatch(f -> Boolean.TRUE.equals(f.get("active"))));
		assertTrue(list(all, "faculty").stream().anyMatch(f -> Boolean.FALSE.equals(f.get("active")) && "Retired".equals(f.get("exitReason"))));
		assertTrue(list(mgmt, "faculty").stream().noneMatch(f -> f.get("id").equals("EMP1009")));
		assertFalse(api.call("GET", "/api/researchers", director(), null).body().contains("EMP1009"), "management: current faculty only, on the older list too");
		assertTrue(api.call("GET", "/api/researchers", office(), null).body().contains("EMP1009"), "the Office keeps former faculty");
		assertEquals(404, api.call("GET", "/api/researchers/lookup?kind=employee&value=EMP1009", director(), null).statusCode(), "management cannot look up former faculty either");
		assertEquals(200, api.call("GET", "/api/researchers/lookup?kind=employee&value=EMP1009", office(), null).statusCode());
		assertTrue(list(mgmt, "biodata").stream().noneMatch(b -> b.get("facultyId").equals("EMP1009")));
		assertEquals(List.of(), mgmt.get("profileChanges"));
		// faculty: only records they are credited on; colleagues by name only
		for (String k : KINDS) for (var r : list(me, k)) assertTrue(r.toString().contains("EMP1002"), k + " " + r.get("id"));
		var colleague = list(me, "faculty").stream().filter(f -> !f.get("id").equals("EMP1002")).findFirst().orElseThrow();
		assertEquals("", colleague.get("email"));
		assertEquals(1, list(me, "biodata").size());
		// another institution's records are simply not found; nothing of XYZ shows up for ABC
		var xyz = data(api.signIn("vc@xyz.ac.in", "Admin@1234"));
		String xyzId = (String) list(xyz, "publications").get(0).get("id");
		assertFalse(api.call("GET", "/api/data", office(), null).body().contains("xyz.ac.in"));
		assertEquals(404, api.call("POST", "/api/office/approvals/publications/" + xyzId + "/start", office(), null).statusCode() == 404
			|| list(all, "publications").stream().anyMatch(r -> r.get("id").equals(xyzId)) ? 404 : 0);
	}

	@Test
	void theDataSliceAnswersNotModifiedWhenNothingChanged() throws Exception {
		setup();
		Caller dean = director();
		var first = api.call("GET", "/api/data", dean, null);
		String etag = first.headers().firstValue("ETag").orElseThrow();
		var again = TestApi.HTTP.send(HttpRequest.newBuilder(URI.create(api.url("/api/data"))).header("Cookie", dean.cookie()).header("If-None-Match", etag).GET().build(), HttpResponse.BodyHandlers.ofString());
		assertEquals(304, again.statusCode());
		assertEquals("", again.body());
	}

	@Test
	void theReviewWorkflowFromSubmissionToApproval() throws Exception {
		setup();
		Caller fac = faculty("a"), office = office(), dean = director();
		String id = field(api.call("POST", "/api/records/fdps", fac, fdp("API workflow")).body(), "result");
		assertTrue(id.startsWith("FDP"), id);
		assertEquals(403, api.call("POST", "/api/office/approvals/fdps/" + id + "/start", dean, null).statusCode());
		assertEquals(403, api.call("POST", "/api/office/approvals/fdps/" + id + "/review", fac, "{\"decision\":\"Approved\"}").statusCode());
		assertFalse(api.call("GET", "/api/data", dean, null).body().contains(id));                                            // not approved: management cannot see it
		assertEquals(200, api.call("POST", "/api/office/approvals/fdps/" + id + "/start", office, null).statusCode());
		assertTrue(api.call("GET", "/api/office/approvals?view=review", office, null).body().contains(id));
		assertEquals(403, api.call("POST", "/api/records/fdps", fac, fdp("changed").replace("\"title\"", "\"id\":\"" + id + "\",\"title\"")).statusCode()); // locked under review
		assertEquals(400, api.call("POST", "/api/office/approvals/fdps/" + id + "/review", office, "{\"decision\":\"Rework\",\"remark\":\"\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/fdps/" + id + "/review", office, "{\"decision\":\"Rework\",\"remark\":\"Upload the certificate.\"}").statusCode());
		String resubmit = fdp("API workflow").replace("\"title\"", "\"id\":\"" + id + "\",\"note\":\"Uploaded.\",\"title\"");
		assertEquals(200, api.call("POST", "/api/records/fdps", fac, resubmit).statusCode());
		assertTrue(api.call("GET", "/api/office/approvals?view=awaiting", office, null).body().contains(id));
		assertEquals(200, api.call("POST", "/api/office/approvals/fdps/" + id + "/review", office, "{\"decision\":\"Approved\",\"remark\":\"Verified.\"}").statusCode());
		var mine = list(data(fac), "fdps").stream().filter(r -> r.get("id").equals(id)).findFirst().orElseThrow();
		assertEquals("Approved", mine.get("status"));
		assertEquals(List.of("Created", "Submitted", "Review started", "Returned for correction", "Edited", "Resubmitted", "Review started", "Approved"),
			((List<?>) mine.get("history")).stream().map(h -> ((Map<?, ?>) h).get("action")).toList());
		var seen = list(data(dean), "fdps").stream().filter(r -> r.get("id").equals(id)).findFirst().orElseThrow();
		assertEquals(List.of("Created", "Approved"), ((List<?>) seen.get("history")).stream().map(h -> ((Map<?, ?>) h).get("action")).toList());
		assertFalse(seen.toString().contains("Verified.") || seen.toString().contains("Uploaded."));
		String audit = api.call("GET", "/api/office/audit", office, null).body();
		assertTrue(audit.contains("Entry approved") && audit.contains("Entry returned for correction"), audit);
	}

	@Test
	void entryRulesAreCheckedOnTheServer() throws Exception {
		setup();
		Caller fac = faculty("a"), office = office();
		String award = "{\"record\":{\"category\":\"Award\",\"title\":\"Test award\",\"awardedBy\":\"IEEE\",\"level\":\"National\",\"awardDate\":\"2026-08-01\",\"citation\":\"x\",\"prizeAmount\":0,\"certificateName\":\"a.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award.replace("\"Award\",\"title\"", "\"Made up\",\"title\"")).statusCode());
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award.replace("2026-08-01", "2030-01-01")).statusCode());
		assertEquals(200, api.call("POST", "/api/records/awards", fac, award).statusCode());
		String ip = "{\"record\":{\"ipType\":\"Patent\",\"title\":\"A method\",\"description\":\"An invention.\",\"stage\":\"Filed\",\"applicationNumber\":\"API-1\",\"filingDate\":\"2026-05-01\",\"office\":\"Indian Patent Office\",\"owner\":\"University\",\"declared\":true,\"documentName\":\"r.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/ipr", fac, ip.replace("\"Filed\"", "\"Registered\"")).statusCode());
		assertEquals(400, api.call("POST", "/api/records/ipr", fac, ip.replace(",\"declared\":true", "")).statusCode());
		assertEquals(200, api.call("POST", "/api/records/ipr", fac, ip).statusCode());
		assertEquals(400, api.call("POST", "/api/records/ipr", fac, ip).statusCode());                                    // same application number
		String grant = "{\"record\":{\"unit\":\"Indian Grant\",\"grantType\":\"Research Project\",\"enclosures\":[\"proposal.pdf\"],\"title\":\"G\",\"agency\":\"DST\",\"appliedAmount\":100000,\"appliedDate\":\"2026-08-01\",\"durationMonths\":12,\"investigators\":[{\"kind\":\"Faculty\",\"code\":\"EMP1001\",\"name\":\"A\",\"role\":\"PI\",\"sharePct\":60}]},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/grants", fac, grant).statusCode());                              // shares must add up to 100%
		String gid = field(api.call("POST", "/api/records/grants", fac, grant.replace("60}", "100}")).body(), "result");
		assertEquals(400, api.call("POST", "/api/office/approvals/grants/" + gid + "/outcome", office, "{\"outcome\":\"Ongoing\",\"sanctionedAmount\":1,\"receivedAmount\":0}").statusCode()); // not approved yet
		assertEquals(200, api.call("POST", "/api/office/approvals/grants/" + gid + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		assertEquals(400, api.call("POST", "/api/office/approvals/grants/" + gid + "/outcome", office, "{\"outcome\":\"Ongoing\",\"sanctionedAmount\":10,\"receivedAmount\":20}").statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/grants/" + gid + "/outcome", office, "{\"outcome\":\"Ongoing\",\"sanctionDate\":\"2026-09-01\",\"sanctionedAmount\":90000,\"receivedAmount\":40000}").statusCode());
		assertTrue(api.call("GET", "/api/data", director(), null).body().contains("\"sanctionedAmount\":90000"));
		// drafts can be deleted by their owner only
		String draft = field(api.call("POST", "/api/records/fdps", fac, fdp("Draft to delete").replace("\"submit\":true", "\"submit\":false")).body(), "result");
		assertEquals(404, api.call("DELETE", "/api/records/fdps/" + draft, faculty("b"), null).statusCode());
		assertEquals(200, api.call("DELETE", "/api/records/fdps/" + draft, fac, null).statusCode());
		// management never writes
		assertEquals(403, api.call("POST", "/api/records/fdps", director(), fdp("x")).statusCode());
	}

	@Test
	void profileUpdatesReachTheProfileOnlyAfterApproval() throws Exception {
		setup();
		Caller fac = faculty("c"), office = office();
		var mine = data(fac);
		var bio = list(mine, "biodata").get(0);
		var me = list(mine, "faculty").stream().filter(f -> f.get("id").equals("EMP1003")).findFirst().orElseThrow();
		String contact = "{\"email\":\"" + me.get("email") + "\",\"phone\":\"" + me.get("phone") + "\",\"orcid\":\"" + me.get("orcid") + "\",\"scopusId\":\"" + me.get("scopusId") + "\"}";
		bio.put("links", Map.of("linkedin", "https://example.com/me"));
		assertEquals(400, api.call("POST", "/api/profile-changes", fac, "{\"biodata\":" + JSON.writeValueAsString(bio) + ",\"contact\":" + contact + ",\"submit\":true}").statusCode());
		bio.put("links", Map.of("linkedin", "https://www.linkedin.com/in/someone", "twitter", "https://x.com/someone"));
		bio.put("phdGuided", 99);
		bio.put("summary", "Updated through the API.");
		var proposed = api.call("POST", "/api/profile-changes", fac, "{\"biodata\":" + JSON.writeValueAsString(bio) + ",\"contact\":" + contact + ",\"submit\":true}");
		assertEquals(200, proposed.statusCode(), proposed.body());
		String id = field(proposed.body(), "result");
		assertFalse(api.call("GET", "/api/data", director(), null).body().contains("Updated through the API."));             // not live yet
		assertEquals(403, api.call("POST", "/api/office/approvals/profiles/" + id + "/review", director(), "{\"decision\":\"Approved\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/profiles/" + id + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		var live = list(data(director()), "biodata").stream().filter(b -> b.get("facultyId").equals("EMP1003")).findFirst().orElseThrow();
		assertEquals("Updated through the API.", live.get("summary"));
		assertEquals("https://x.com/someone", ((Map<?, ?>) live.get("links")).get("twitter"));
		long phd = ((List<?>) live.get("supervision")).stream().filter(s -> "PhD".equals(((Map<?, ?>) s).get("degree")) && "Completed".equals(((Map<?, ?>) s).get("status"))).count();
		if (phd > 0) assertEquals(phd, ((Number) live.get("phdGuided")).longValue());                                       // counted from the list, 99 ignored
		assertEquals(403, api.call("PUT", "/api/biodata/EMP1003", fac, "{}").statusCode());
	}

	@Test
	void theOfficeAdministersFacultySettingsAndNotices() throws Exception {
		setup();
		Caller office = office(), dean = director();
		var all = data(office);
		var f2 = list(all, "faculty").stream().filter(f -> f.get("id").equals("EMP1002")).findFirst().orElseThrow();
		assertEquals(403, api.call("PUT", "/api/faculty/EMP1002", dean, JSON.writeValueAsString(f2)).statusCode());
		assertEquals(403, api.call("POST", "/api/faculty", office, JSON.writeValueAsString(f2)).statusCode());
		f2.put("active", false);
		assertEquals(400, api.call("PUT", "/api/faculty/EMP1002", office, JSON.writeValueAsString(f2)).statusCode());          // why and when they left
		f2.put("exitReason", "Resigned");
		f2.put("exitDate", "2026-10-31");
		Caller b = faculty("b");
		assertEquals(200, api.call("PUT", "/api/faculty/EMP1002", office, JSON.writeValueAsString(f2)).statusCode());
		assertEquals(401, api.call("GET", "/api/data", b, null).statusCode());                                                // their session ended
		assertEquals(403, api.login("faculty.b@abc.edu.in", "Faculty@123").statusCode());
		assertTrue(list(data(dean), "faculty").stream().noneMatch(f -> f.get("id").equals("EMP1002")));
		f2.put("active", true);
		assertEquals(200, api.call("PUT", "/api/faculty/EMP1002", office, JSON.writeValueAsString(f2)).statusCode());
		b = faculty("b"); // restored: signs in again (the earlier session ended when they were marked as former)

		@SuppressWarnings("unchecked") Map<String, Object> settings = (Map<String, Object>) all.get("settings");
		assertEquals(403, api.call("PUT", "/api/settings", dean, JSON.writeValueAsString(settings)).statusCode());
		@SuppressWarnings("unchecked") List<String> depts = new java.util.ArrayList<>((List<String>) settings.get("departments"));
		var without = new java.util.LinkedHashMap<>(settings);
		without.put("departments", depts.subList(1, depts.size()));
		assertEquals(400, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(without)).statusCode());          // a department with faculty
		settings.put("institutionTagline", "Updated by the Office");
		settings.put("targets", Map.of("publicationsPerFaculty", 3));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", b, null).body().contains("Updated by the Office"));
		assertEquals(403, api.call("POST", "/api/notices", dean, "{\"title\":\"x\"}").statusCode());
		assertEquals(400, api.call("POST", "/api/notices", office, "{\"title\":\"\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/notices", office, "{\"title\":\"API notice\",\"body\":\"Hello\"}").statusCode());
		var notices = list(data(b), "notices");
		String nid = (String) notices.stream().filter(n -> n.get("title").equals("API notice")).findFirst().orElseThrow().get("id");
		assertEquals(200, api.call("DELETE", "/api/notices/" + nid, office, null).statusCode());
		assertFalse(api.call("GET", "/api/data", b, null).body().contains("API notice"));
		// a record kind switched off cannot be entered (G28)
		settings.put("features", Map.of("seedMoney", false));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertEquals(403, api.call("POST", "/api/records/seedMoney", b, "{\"record\":{\"title\":\"x\"},\"submit\":false}").statusCode());
		settings.put("features", Map.of("seedMoney", true));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());

		// The Office's submission rules (G31, 2026-12-01): the seed money limit and whether a publication needs its full text.
		@SuppressWarnings("unchecked") Map<String, Object> limits = (Map<String, Object>) settings.get("limits");
		assertEquals(500000, ((Number) limits.get("seedMoneyMax")).intValue(), "default limit");
		assertEquals(true, limits.get("pdfRequired"), "full text required by default");
		settings.put("seedMoneyWindowOpen", true);
		String seed = "{\"record\":{\"title\":\"S\",\"abstract\":\"A\",\"category\":\"Faculty\",\"requestedAmount\":600000,\"appliedDate\":\"2026-12-01\",\"investigators\":[{\"kind\":\"Faculty\",\"code\":\"EMP1002\",\"name\":\"B\",\"role\":\"PI\",\"sharePct\":100}]},\"submit\":true}";
		String paper = "{\"record\":{\"entryType\":\"Journal Article\",\"title\":\"No full text\",\"venue\":\"J\",\"year\":2025,\"doi\":\"10.5555/no-full-text\",\"authors\":[{\"kind\":\"Faculty\",\"code\":\"EMP1002\",\"name\":\"B\"}]},\"submit\":true}";
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		String tooMuch = api.call("POST", "/api/records/seedMoney", b, seed).body();
		assertTrue(tooMuch.contains("between ₹1 and ₹5,00,000"), tooMuch);
		String noText = api.call("POST", "/api/records/publications", b, paper).body();
		assertTrue(noText.contains("Upload the full text"), noText);
		settings.put("limits", Map.of("seedMoneyMax", 0, "pdfRequired", true));
		assertTrue(api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).body().contains("seed money limit must be between"));
		settings.put("limits", Map.of("seedMoneyMax", 750000, "pdfRequired", false));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", b, null).body().contains("\"seedMoneyMax\":750000"), "faculty see the new limit");
		var okSeed = api.call("POST", "/api/records/seedMoney", b, seed);
		assertEquals(200, okSeed.statusCode(), okSeed.body());
		assertTrue(api.call("POST", "/api/records/seedMoney", b, seed.replace("600000", "750001")).body().contains("between ₹1 and ₹7,50,000"));
		var okPaper = api.call("POST", "/api/records/publications", b, paper);
		assertEquals(200, okPaper.statusCode(), okPaper.body());
		settings.remove("limits"); // an older client that does not send the rules keeps them
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", b, null).body().contains("\"seedMoneyMax\":750000"));
		settings.put("seedMoneyWindowOpen", false);
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());

		// Reports per institution (G32, 2026-12-01): reports switched off, NAAC and NIRF switched on; only valid ids are kept.
		@SuppressWarnings("unchecked") Map<String, Object> reports = (Map<String, Object>) settings.get("reports");
		assertEquals(Map.of("hidden", List.of(), "naac", false, "nirf", false), reports, "by default every report is on and accreditation reports are off");
		settings.put("reports", Map.of("hidden", List.of("pub-oa", "pub-oa", "Bad Id!", "grt-all"), "naac", true, "nirf", "yes"));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		String slice = api.call("GET", "/api/data", dean, null).body();
		assertTrue(slice.contains("\"reports\":{\"hidden\":[\"pub-oa\",\"grt-all\"],\"naac\":true,\"nirf\":false}"), slice.replaceAll("(?s).*(\"reports\":\\{[^}]*\\}).*", "$1"));
		settings.remove("reports"); // an older client that does not send them keeps them
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", b, null).body().contains("\"naac\":true"));

		// Schools of a university: every department in exactly one school; the data slice carries them to every role.
		var half = depts.size() / 2;
		var schools = List.of(Map.of("name", "School of One", "departments", depts.subList(0, half)), Map.of("name", "School of Two", "departments", depts.subList(half, depts.size())));
		settings.put("schools", List.of(Map.of("name", "School of One", "departments", depts.subList(0, half))));
		assertTrue(api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).body().contains("Choose a school for"));  // some departments in no school
		settings.put("schools", List.of(Map.of("name", "A", "departments", depts), Map.of("name", "B", "departments", depts.subList(0, 1))));
		assertTrue(api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).body().contains("belongs to one school"));
		settings.put("schools", List.of(Map.of("name", "A", "departments", depts), Map.of("name", "a", "departments", List.of())));
		assertTrue(api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).body().contains("two schools"));
		settings.put("schools", schools);
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", dean, null).body().contains("School of Two"));
		settings.remove("schools"); // an older client that does not send schools keeps them
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", b, null).body().contains("School of One"));
		settings.put("schools", List.of()); // back to an institute without schools
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertFalse(api.call("GET", "/api/data", b, null).body().contains("School of One"));
	}

	@Test
	void enquiriesAreValidatedAndStored() throws Exception {
		setup();
		String enq = "{\"institutionName\":\"Test College\",\"institutionType\":\"College\",\"contactName\":\"T\",\"email\":\"t@college.example\",\"country\":\"India\",\"state\":\"KA\",\"city\":\"B\",\"facultyCount\":\"50\",\"interest\":\"Other\",\"consent\":\"yes\"}";
		assertEquals(400, api.call("POST", "/api/enquiries", Caller.NOBODY, enq.replace("\"city\":\"B\"", "\"city\":\"\"")).statusCode());
		assertEquals(400, api.call("POST", "/api/enquiries", Caller.NOBODY, enq.replace("\"consent\":\"yes\"", "\"consent\":\"\"")).statusCode());
		assertEquals(403, api.call("POST", "/api/enquiries", Caller.NOBODY, enq, false).statusCode());                         // CSRF header
		assertEquals(200, api.call("POST", "/api/enquiries", Caller.NOBODY, enq).statusCode());
		assertEquals(200, api.call("POST", "/api/enquiries", Caller.NOBODY, enq.replace("\"consent\"", "\"website\":\"spam\",\"consent\"")).statusCode()); // honeypot: accepted, not stored
	}

	// ---------- Cases ported from rdms-web/server/api.test.ts (the prototype server is retired) ----------

	@Test
	void aRecordFromAnotherInstitutionIsSimplyNotFound() throws Exception {
		setup();
		Caller xyzOffice = api.signIn("office@xyz.ac.in", "Office@1234"), office = office(), fac = faculty("c");
		var abcIds = new java.util.HashSet<Object>();
		for (String k : KINDS) list(data(office), k).forEach(r -> abcIds.add(r.get("id")));
		String foreign = (String) list(data(xyzOffice), "fdps").stream().map(r -> r.get("id")).filter(id -> !abcIds.contains(id)).findFirst().orElseThrow();
		assertEquals(404, api.call("POST", "/api/office/approvals/fdps/" + foreign + "/start", office, null).statusCode());
		assertEquals(404, api.call("DELETE", "/api/records/fdps/" + foreign, fac, null).statusCode());
		assertFalse(api.call("GET", "/api/data", office, null).body().contains("\"" + foreign + "\""));
	}

	@Test
	void theClientCannotChooseTheInstitution() throws Exception {
		setup();
		Caller fac = faculty("c");
		String plain = api.call("GET", "/api/data", fac, null).body();
		for (String path : new String[] { "/api/data?institution=xyz", "/api/data?tenant=xyz&slug=xyz" }) {
			var r = TestApi.HTTP.send(java.net.http.HttpRequest.newBuilder(URI.create(api.url(path))).header("Cookie", fac.cookie()).header("X-Tenant", "xyz").header("X-Institution", "xyz").GET().build(),
				HttpResponse.BodyHandlers.ofString());
			assertEquals(200, r.statusCode());
			assertTrue(r.body().contains("ABC Institute of Technology") && !r.body().contains("XYZ University"), "the account decides the institution");
			assertEquals(JSON.readValue(plain, Map.class).get("settings"), JSON.readValue(r.body(), Map.class).get("settings"));
		}
	}

	@Test
	void facultyGetOnlyTheirOwnRecordsAndColleaguesNamesAndDepartments() throws Exception {
		setup();
		Caller fac = faculty("c");
		var d = data(fac);
		String me = (String) ((Map<?, ?>) JSON.readValue(api.call("GET", "/api/session", fac, null).body(), Map.class).get("user")).get("facultyId");
		for (String k : KINDS) for (var r : list(d, k)) assertTrue(r.toString().contains(me), k + " " + r.get("id") + " does not credit " + me);
		for (var f : list(d, "faculty")) if (!me.equals(f.get("id"))) {
			assertTrue(f.get("name") != null && f.get("department") != null);
			assertEquals("", f.getOrDefault("email", ""), "no colleague email");
			assertEquals("", f.getOrDefault("phone", ""), "no colleague phone");
		}
		assertTrue(list(d, "biodata").stream().allMatch(b -> me.equals(b.get("facultyId"))), "own profile only");
	}

	@Test
	void facultyCannotActAsManagementOrTouchAnotherFacultyMembersEntry() throws Exception {
		setup();
		Caller c = faculty("c"), d = faculty("d");
		String draft = field(api.call("POST", "/api/records/fdps", c, fdp("Mine").replace("\"submit\":true", "\"submit\":false")).body(), "result");
		String edit = fdp("Taken over").replace("\"title\"", "\"id\":\"" + draft + "\",\"title\"").replace("\"submit\":true", "\"submit\":false");
		int put = api.call("POST", "/api/records/fdps", d, edit).statusCode();
		assertTrue(put == 403 || put == 404, "another faculty member's draft cannot be edited (404 hides that it exists): " + put);
		int del = api.call("DELETE", "/api/records/fdps/" + draft, d, null).statusCode();
		assertTrue(del == 403 || del == 404, "status " + del);
		assertEquals(403, api.call("PUT", "/api/settings", d, "{}").statusCode());
		assertEquals(403, api.call("GET", "/api/office/users", d, null).statusCode());
		assertEquals(403, api.call("POST", "/api/office/approvals/fdps/" + draft + "/start", d, null).statusCode());
		assertEquals(200, api.call("DELETE", "/api/records/fdps/" + draft, c, null).statusCode()); // the owner may delete a draft
	}

	@Test
	void honoursAndAwardsAreSavedCheckedAndApprovedThroughTheApi() throws Exception {
		setup();
		Caller fac = faculty("c"), office = office(), dean = director();
		String award = "{\"record\":{\"category\":\"Award\",\"title\":\"Ported award\",\"awardedBy\":\"IEEE\",\"level\":\"National\",\"awardDate\":\"2026-08-01\",\"citation\":\"For work\",\"prizeAmount\":5000,\"certificateName\":\"a.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award.replace("2026-08-01", "2099-01-01")).statusCode());      // not in the future
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award.replace("5000", "-1")).statusCode());                   // no negative prize
		String id = field(api.call("POST", "/api/records/awards", fac, award).body(), "result");
		assertTrue(id.startsWith("AWD"), id);
		assertFalse(api.call("GET", "/api/data", dean, null).body().contains(id));
		assertEquals(200, api.call("POST", "/api/office/approvals/awards/" + id + "/start", office, null).statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/awards/" + id + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		assertTrue(list(data(dean), "awards").stream().anyMatch(r -> id.equals(r.get("id")) && "Ported award".equals(r.get("title"))));
	}

	@Test
	void grantStatusNeedsTheSanctionForOngoingAndCompleted() throws Exception {
		setup();
		Caller fac = faculty("d"), office = office();
		String grant = "{\"record\":{\"unit\":\"Indian Grant\",\"grantType\":\"Research Project\",\"enclosures\":[\"proposal.pdf\"],\"title\":\"Status test\",\"agency\":\"DST\",\"appliedAmount\":100000,\"appliedDate\":\"2026-08-01\",\"durationMonths\":24,\"investigators\":[{\"kind\":\"Faculty\",\"code\":\"EMP1004\",\"name\":\"D\",\"role\":\"PI\",\"sharePct\":100}]},\"submit\":true}";
		String gid = field(api.call("POST", "/api/records/grants", fac, grant).body(), "result");
		assertEquals(200, api.call("POST", "/api/office/approvals/grants/" + gid + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		String path = "/api/office/approvals/grants/" + gid + "/outcome";
		assertEquals(400, api.call("POST", path, office, "{\"outcome\":\"Sanctioned\",\"sanctionDate\":\"2026-09-01\",\"sanctionedAmount\":90000}").statusCode());   // the old word is gone
		assertEquals(400, api.call("POST", path, office, "{\"outcome\":\"Ongoing\",\"sanctionedAmount\":90000}").statusCode());                                       // no sanction date
		assertEquals(400, api.call("POST", path, office, "{\"outcome\":\"Completed\",\"sanctionDate\":\"2026-09-01\",\"sanctionedAmount\":0}").statusCode());      // no amount
		assertEquals(400, api.call("POST", path, office, "{\"outcome\":\"Ongoing\",\"sanctionDate\":\"2099-01-01\",\"sanctionedAmount\":90000}").statusCode());    // in the future
		assertEquals(200, api.call("POST", path, office, "{\"outcome\":\"Ongoing\",\"sanctionDate\":\"2026-09-01\",\"sanctionedAmount\":90000,\"receivedAmount\":30000}").statusCode());
		assertEquals(200, api.call("POST", path, office, "{\"outcome\":\"Not Sanctioned\"}").statusCode());                                                          // no sanction needed
	}

	@Test
	void studentCollaborationsAndIndustryProjectsGoThroughApproval() throws Exception {
		setup();
		Caller fac = faculty("c"), office = office(), dean = director();
		String stu = "{\"record\":{\"studentName\":\"A Student\",\"degree\":\"PhD\",\"programme\":\"PhD, Physics\",\"collaborationType\":\"Thesis / Dissertation\",\"role\":\"Supervisor\","
			+ "\"title\":\"A thesis\",\"fromDate\":\"2024-07-01\",\"workStatus\":\"Ongoing\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/students", fac, stu.replace("\"PhD\",\"programme", "\"BSc\",\"programme")).statusCode());          // unknown degree
		assertEquals(400, api.call("POST", "/api/records/students", fac, stu.replace("\"Ongoing\"", "\"Completed\"")).statusCode());                         // completed needs an end date
		assertEquals(400, api.call("POST", "/api/records/students", fac, stu.replace("2024-07-01", "2099-07-01")).statusCode());                                // starts in the future
		String sid = field(api.call("POST", "/api/records/students", fac, stu).body(), "result");
		assertTrue(sid.startsWith("STU"), sid);
		String ind = "{\"record\":{\"company\":\"Acme Pvt Ltd\",\"projectType\":\"Consultancy\",\"title\":\"Process study\",\"role\":\"Consultant\",\"amount\":250000,"
			+ "\"fromDate\":\"2026-01-10\",\"toDate\":\"2026-06-30\",\"workStatus\":\"Completed\",\"agreementName\":\"mou.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/industry", fac, ind.replace(",\"agreementName\":\"mou.pdf\"", "")).statusCode());                   // agreement needed to submit
		assertEquals(200, api.call("POST", "/api/records/industry", fac, ind.replace(",\"agreementName\":\"mou.pdf\"", "").replace("\"submit\":true", "\"submit\":false")).statusCode()); // fine as a draft
		assertEquals(400, api.call("POST", "/api/records/industry", fac, ind.replace("\"Consultant\"", "\"Owner\"")).statusCode());
		assertEquals(400, api.call("POST", "/api/records/industry", fac, ind.replace("2026-06-30", "2025-01-01")).statusCode());                                // ends before it starts
		String iid = field(api.call("POST", "/api/records/industry", fac, ind).body(), "result");
		assertTrue(iid.startsWith("IND"), iid);
		assertFalse(api.call("GET", "/api/data", dean, null).body().contains(iid));
		assertEquals(403, api.call("POST", "/api/office/approvals/industry/" + iid + "/review", fac, "{\"decision\":\"Approved\"}").statusCode());
		for (String[] k : new String[][] { { "students", sid }, { "industry", iid } })
			assertEquals(200, api.call("POST", "/api/office/approvals/" + k[0] + "/" + k[1] + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		var d = data(dean);
		assertTrue(list(d, "students").stream().anyMatch(r -> sid.equals(r.get("id"))) && list(d, "industry").stream().anyMatch(r -> iid.equals(r.get("id"))));
		assertEquals(403, api.call("POST", "/api/records/industry", dean, ind).statusCode());
	}

	@Test
	void awardPhotosAndConductedConferencesAreChecked() throws Exception {
		setup();
		Caller fac = faculty("a");
		String award = "{\"record\":{\"category\":\"Award\",\"title\":\"Photo award\",\"awardedBy\":\"IEEE\",\"level\":\"National\",\"awardDate\":\"2026-08-01\",\"certificateName\":\"a.pdf\",\"photos\":[\"stage.jpg\"]},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award.replace("stage.jpg", "stage.pdf")).statusCode());                                   // photos are images
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award.replace("\"stage.jpg\"", "\"1.jpg\",\"2.jpg\",\"3.png\",\"4.png\",\"5.webp\",\"6.jpeg\"")).statusCode()); // at most five
		String aid = field(api.call("POST", "/api/records/awards", fac, award).body(), "result");
		assertTrue(api.call("GET", "/api/data", fac, null).body().contains("stage.jpg"), aid);
		String conf = "{\"record\":{\"participation\":\"Organised\",\"conferenceName\":\"National Conference\",\"venue\":\"Mangaluru\",\"country\":\"India\",\"level\":\"National\",\"mode\":\"Offline\","
			+ "\"fromDate\":\"2026-08-01\",\"toDate\":\"2026-08-02\",\"organisingRole\":\"Convener\",\"participants\":150,\"papersPresented\":40,\"reportName\":\"report.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/conferences", fac, conf.replace("\"Convener\"", "\"Chief guest\"")).statusCode());
		assertEquals(400, api.call("POST", "/api/records/conferences", fac, conf.replace("\"participants\":150", "\"participants\":0")).statusCode());
		assertTrue(field(api.call("POST", "/api/records/conferences", fac, conf).body(), "result").startsWith("CNF"));
	}

	@org.springframework.beans.factory.annotation.Autowired in.co.mentoredge.unirise.api.PublicationLookup lookup;

	@Test
	void publicationsAreFilledInAndCheckedFromCrossrefAndOpenAlex() throws Exception { // 2026-12-14, with canned answers instead of the internet
		setup();
		String crOk = "{\"message\":{\"type\":\"journal-article\",\"title\":[\"Soil moisture sensing with <i>low-cost</i> probes\"],\"container-title\":[\"Journal of Field Sensing\"],"
			+ "\"ISSN\":[\"1234-5679\"],\"published-print\":{\"date-parts\":[[2025,3]]},\"publisher\":\"Field Press\",\"author\":[{\"given\":\"F.\",\"family\":\"A\"},{\"given\":\"Ravi\",\"family\":\"Kumar\"}]}}";
		String oaOk = "{\"id\":\"https://openalex.org/W1\",\"title\":\"Soil moisture sensing with low-cost probes\",\"publication_year\":2025,\"open_access\":{\"is_oa\":true},"
			+ "\"authorships\":[{\"author\":{\"display_name\":\"Faculty A\",\"orcid\":\"https://orcid.org/0000-0003-4975-2709\"},\"institutions\":[{\"display_name\":\"ABC Institute of Technology\",\"country_code\":\"IN\"}],\"raw_affiliation_strings\":[]},"
			+ "{\"author\":{\"display_name\":\"Ravi Kumar\",\"orcid\":null},\"institutions\":[{\"display_name\":\"Another University\",\"country_code\":\"IN\"}],\"raw_affiliation_strings\":[]}]}";
		String crOther = "{\"message\":{\"type\":\"journal-article\",\"title\":[\"A completely different paper\"],\"container-title\":[\"Other Journal\"],\"ISSN\":[\"9999-9999\"],"
			+ "\"published-print\":{\"date-parts\":[[2019]]},\"author\":[{\"given\":\"Someone\",\"family\":\"Else\"}]}}";
		// 2026-12-15: a conference paper (with the event Crossref registers) and the works under an ORCID
		String crConf = "{\"message\":{\"type\":\"proceedings-article\",\"title\":[\"Edge sensing for farms\"],\"container-title\":[\"Proceedings of ICFS 2025\"],"
			+ "\"published-print\":{\"date-parts\":[[2025,9]]},\"author\":[{\"given\":\"F.\",\"family\":\"A\"}],"
			+ "\"event\":{\"name\":\"International Conference on Field Sensing\",\"location\":\"Pune, India\",\"start\":{\"date-parts\":[[2025,8,10]]},\"end\":{\"date-parts\":[[2025,8,12]]}}}}";
		String oaConf = oaOk.replace("Soil moisture sensing with low-cost probes", "Edge sensing for farms");
		String works = "{\"results\":[{\"doi\":\"https://doi.org/10.5555/unirise-ok\",\"title\":\"Soil moisture sensing with low-cost probes\",\"publication_year\":2025,\"type\":\"article\",\"type_crossref\":\"journal-article\"},"
			+ "{\"doi\":\"https://doi.org/10.5555/unirise-new\",\"title\":\"A paper not entered yet\",\"publication_year\":2024,\"type\":\"article\",\"type_crossref\":\"proceedings-article\",\"primary_location\":{\"source\":{\"display_name\":\"Proc. X\"}}},"
			+ "{\"doi\":null,\"title\":\"No DOI\",\"publication_year\":2023}]}";
		lookup.useFetcher(url -> url.contains("author.orcid:0000-0003-4975-2709") ? works
			: url.contains("unirise-ok") || url.contains("unirise-draft") ? (url.contains("crossref") ? crOk : oaOk)
			: url.contains("unirise-conf") ? (url.contains("crossref") ? crConf : oaConf)
			: url.contains("unirise-other") ? (url.contains("crossref") ? crOther : null) : null);
		Caller fac = faculty("a"), office = office();
		// the form fills itself in from the DOI (a doi.org link works too)
		var found = api.call("GET", "/api/doi-lookup?doi=https://doi.org/10.5555/unirise-ok", fac, null);
		assertEquals(200, found.statusCode(), found.body());
		assertTrue(found.body().contains("\"title\":\"Soil moisture sensing with low-cost probes\"") && found.body().contains("\"issn\":\"12345679\"") && found.body().contains("\"year\":2025"), found.body());
		assertTrue(api.call("GET", "/api/doi-lookup?doi=10.5555/unirise-missing", fac, null).body().contains("\"found\":false"));
		assertEquals(400, api.call("GET", "/api/doi-lookup?doi=not-a-doi", fac, null).statusCode());
		assertEquals(403, api.call("GET", "/api/doi-lookup?doi=10.5555/unirise-ok", director(), null).statusCode());          // management doesn't enter papers
		assertEquals(403, api.call("GET", "/api/office/approvals/publications/checks", fac, null).statusCode());              // checks are the Office's
		String pub = "{\"record\":{\"entryType\":\"Journal Article\",\"title\":\"TITLE\",\"venue\":\"Journal of Field Sensing\",\"year\":2025,\"issn\":\"12345679\",\"doi\":\"DOI\","
			+ "\"pdfName\":\"p.pdf\",\"authors\":[{\"kind\":\"Faculty\",\"code\":\"EMP1001\",\"name\":\"Faculty A\"}]},\"submit\":true}";
		String ok = field(api.call("POST", "/api/records/publications", fac, pub.replace("TITLE", "Soil moisture sensing with low-cost probes").replace("DOI", "10.5555/unirise-ok")).body(), "result");
		String other = field(api.call("POST", "/api/records/publications", fac, pub.replace("TITLE", "My other paper").replace("DOI", "10.5555/unirise-other")).body(), "result");
		String missing = field(api.call("POST", "/api/records/publications", fac, pub.replace("TITLE", "Unregistered paper").replace("DOI", "10.5555/unirise-missing")).body(), "result");
		// checked in the background after submitting
		Map<String, Object> checks = Map.of();
		for (int i = 0; i < 50 && !(checks.containsKey(ok) && checks.containsKey(other) && checks.containsKey(missing)); i++) {
			Thread.sleep(200);
			checks = JSON.readValue(api.call("GET", "/api/office/approvals/publications/checks", office, null).body(), Map.class);
		}
		assertEquals("Verified", ((Map<?, ?>) checks.get(ok)).get("status"), String.valueOf(checks.get(ok)));
		assertEquals("Review", ((Map<?, ?>) checks.get(other)).get("status"), String.valueOf(checks.get(other)));
		assertEquals("NotFound", ((Map<?, ?>) checks.get(missing)).get("status"), String.valueOf(checks.get(missing)));
		assertTrue(String.valueOf(checks.get(other)).contains("Not among the 1 registered authors"), String.valueOf(checks.get(other)));
		// 2026-12-15: a verified publication is accepted automatically (shown as Verified) and reaches management;
		// the others wait for the Office, and management doesn't see them
		var okRec = list(data(director()), "publications").stream().filter(r -> ok.equals(r.get("id"))).findFirst().orElseThrow();
		assertEquals("Approved", okRec.get("status"));
		assertTrue(String.valueOf(okRec.get("history")).contains("action=Verified") && String.valueOf(okRec.get("history")).contains("Automatic check"), String.valueOf(okRec.get("history")));
		assertFalse(list(data(director()), "publications").stream().anyMatch(r -> other.equals(r.get("id")) || missing.equals(r.get("id"))));
		assertTrue(list(data(office), "publications").stream().anyMatch(r -> other.equals(r.get("id")) && "Submitted".equals(r.get("status"))));
		assertTrue(api.call("GET", "/api/notifications", fac, null).body().contains("Verified: publication " + ok));
		// nothing is left to approve in bulk: already accepted, or not verified
		var bulk = api.call("POST", "/api/office/approvals/publications/approve-verified", office, "{\"ids\":[\"" + ok + "\",\"" + other + "\",\"" + missing + "\"]}");
		assertTrue(bulk.body().contains("\"approved\":[]"), bulk.body());
		assertEquals(403, api.call("POST", "/api/office/approvals/publications/approve-verified", fac, "{\"ids\":[\"" + other + "\"]}").statusCode());

		// the faculty member sees the checks of their own entries, and can check a draft before submitting it
		var mine = api.call("GET", "/api/my/checks", fac, null);
		assertTrue(mine.body().contains(ok) && mine.body().contains(other) && mine.body().contains("Not among the 1 registered authors"), mine.body());
		assertFalse(api.call("GET", "/api/my/checks", faculty("b"), null).body().contains(other));
		String draft = field(api.call("POST", "/api/records/publications", fac, pub.replace("TITLE", "Soil moisture sensing with low-cost probes").replace("DOI", "10.5555/unirise-draft").replace("\"submit\":true", "\"submit\":false")).body(), "result");
		var draftCheck = api.call("POST", "/api/my/checks/" + draft, fac, null);
		assertEquals(200, draftCheck.statusCode(), draftCheck.body());
		assertTrue(draftCheck.body().contains("\"status\":\"Verified\""), draftCheck.body());
		assertTrue(list(data(fac), "publications").stream().anyMatch(r -> draft.equals(r.get("id")) && "Draft".equals(r.get("status"))));   // a draft stays a draft
		assertEquals(404, api.call("POST", "/api/my/checks/" + draft, faculty("b"), null).statusCode());                                       // only its own author
		assertEquals(403, api.call("GET", "/api/my/checks", office, null).statusCode());

		// conference papers with a DOI: filled in from the event and checked; they stay with the Office (claims)
		var confFound = api.call("GET", "/api/doi-lookup?doi=10.5555/unirise-conf", fac, null).body();
		assertTrue(confFound.contains("\"name\":\"International Conference on Field Sensing\"") && confFound.contains("\"from\":\"2025-08-10\"") && confFound.contains("\"place\":\"Pune, India\""), confFound);
		String conf = "{\"record\":{\"participation\":\"Paper Presented\",\"conferenceName\":\"International Conference on Field Sensing\",\"paperTitle\":\"Edge sensing for farms\",\"doi\":\"DOI\","
			+ "\"venue\":\"Pune\",\"country\":\"India\",\"level\":\"National\",\"mode\":\"Offline\",\"fromDate\":\"2025-08-10\",\"toDate\":\"2025-08-12\",\"funding\":\"Self\",\"certificateName\":\"c.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/conferences", fac, conf.replace("DOI", "not a doi")).statusCode());
		assertEquals(400, api.call("POST", "/api/records/conferences", fac, conf.replace("DOI", "10.5555/unirise-conf").replace("Paper Presented", "Attended")).statusCode()); // DOI only for a paper
		String cid = field(api.call("POST", "/api/records/conferences", fac, conf.replace("DOI", "10.5555/unirise-conf")).body(), "result");
		Map<String, Object> confChecks = Map.of();
		for (int i = 0; i < 50 && !confChecks.containsKey(cid); i++) {
			Thread.sleep(200);
			confChecks = JSON.readValue(api.call("GET", "/api/office/approvals/conferences/checks", office, null).body(), Map.class);
		}
		assertEquals("Verified", ((Map<?, ?>) confChecks.get(cid)).get("status"), String.valueOf(confChecks.get(cid)));
		assertTrue(list(data(office), "conferences").stream().anyMatch(r -> cid.equals(r.get("id")) && "Submitted".equals(r.get("status"))));
		var confBulk = api.call("POST", "/api/office/approvals/conferences/approve-verified", office, "{\"ids\":[\"" + cid + "\"]}");
		assertTrue(confBulk.body().contains("\"approved\":[\"" + cid + "\"]"), confBulk.body());
		assertEquals(404, api.call("GET", "/api/office/approvals/grants/checks", office, null).statusCode());

		// import from ORCID: what OpenAlex lists, marked as already in UniRise or not
		var sug = api.call("GET", "/api/my/publication-suggestions", fac, null);
		assertEquals(200, sug.statusCode(), sug.body());
		assertTrue(sug.body().contains("\"orcid\":\"0000-0003-4975-2709\""), sug.body());
		assertTrue(sug.body().contains("\"doi\":\"10.5555/unirise-ok\"") && sug.body().contains("\"status\":\"yours\"") && sug.body().contains("\"entryId\":\"" + ok + "\""), sug.body());
		assertTrue(sug.body().contains("\"doi\":\"10.5555/unirise-new\"") && sug.body().contains("\"status\":\"new\"") && sug.body().contains("\"entryType\":\"Conference Paper\""), sug.body());
		assertFalse(sug.body().contains("No DOI"), sug.body());
		assertEquals(403, api.call("GET", "/api/my/publication-suggestions", office, null).statusCode());

		lookup.useFetcher(url -> { throw new java.io.IOException("offline in tests"); });
	}

	@Test
	void indexingIsConfirmedFromTheJournalListsAndCitationsAreCounted() throws Exception { // 2026-12-16
		setup();
		// the platform operator loads the Scopus list (a CSV saved from Elsevier's Excel file, Excel's lost zeros and all)
		String scopus = "Sourcerecord ID,Source Title,Print-ISSN,E-ISSN,Active or Inactive,Titles discontinued by Scopus due to quality issues\n"
			+ "1,Journal of Field Sensing,12345679,,Active,\n2,Nature,280836,14764687,Active,\n3,\"Quick Results, International\",20493630,,Inactive,Discontinued in 2024\n";
		java.util.function.BiFunction<String, String, java.net.http.HttpResponse<String>> load = (path, body) -> {
			try {
				return TestApi.HTTP.send(java.net.http.HttpRequest.newBuilder(URI.create(api.url(path))).header("X-Admin-Key", TestApi.OPERATOR).header("Content-Type", "text/csv")
					.POST(java.net.http.HttpRequest.BodyPublishers.ofString(body)).build(), java.net.http.HttpResponse.BodyHandlers.ofString());
			} catch (Exception e) { throw new RuntimeException(e); }
		};
		var loaded = load.apply("/api/platform/journal-lists/scopus?name=scopus-2026-12.csv", scopus);
		assertEquals(200, loaded.statusCode(), loaded.body());
		assertTrue(loaded.body().contains("\"titles\":3") && loaded.body().contains("scopus-2026-12.csv"), loaded.body());
		assertEquals(400, load.apply("/api/platform/journal-lists/scopus", "Title,Publisher\nA,B\n").statusCode());   // no ISSN column: nothing replaced
		assertEquals(404, load.apply("/api/platform/journal-lists/ugc", scopus).statusCode());
		assertEquals(401, TestApi.HTTP.send(java.net.http.HttpRequest.newBuilder(URI.create(api.url("/api/platform/journal-lists"))).build(), java.net.http.HttpResponse.BodyHandlers.ofString()).statusCode());

		String cr = "{\"message\":{\"type\":\"journal-article\",\"title\":[\"Soil moisture sensing with low-cost probes\"],\"container-title\":[\"Journal of Field Sensing\"],"
			+ "\"ISSN\":[\"ISSN\"],\"published-print\":{\"date-parts\":[[2025,3]]},\"author\":[{\"given\":\"F.\",\"family\":\"A\"}]}}";
		String oa = "{\"id\":\"https://openalex.org/W1\",\"title\":\"Soil moisture sensing with low-cost probes\",\"publication_year\":2025,"
			+ "\"authorships\":[{\"author\":{\"display_name\":\"Faculty A\",\"orcid\":\"https://orcid.org/0000-0003-4975-2709\"},\"institutions\":[{\"display_name\":\"ABC Institute of Technology\",\"country_code\":\"IN\"}],\"raw_affiliation_strings\":[]}]}";
		String counts = "{\"results\":[{\"doi\":\"https://doi.org/10.5555/unirise-idx-on\",\"cited_by_count\":12,\"fwci\":2.4567,"
			+ "\"citation_normalized_percentile\":{\"value\":0.93,\"is_in_top_1_percent\":false,\"is_in_top_10_percent\":true},"
			+ "\"counts_by_year\":[{\"year\":2026,\"cited_by_count\":7},{\"year\":2025,\"cited_by_count\":5}],"
			+ "\"open_access\":{\"is_oa\":true,\"oa_status\":\"green\",\"oa_url\":\"https://repo.example.org/p.pdf\"},"
			+ "\"primary_topic\":{\"display_name\":\"Soil Moisture and Remote Sensing\",\"subfield\":{\"display_name\":\"Earth-Surface Processes\"},\"field\":{\"display_name\":\"Earth and Planetary Sciences\"},\"domain\":{\"display_name\":\"Physical Sciences\"}},"
			+ "\"sustainable_development_goals\":[{\"id\":\"https://metadata.un.org/sdg/2\",\"display_name\":\"Zero hunger\",\"score\":0.71},{\"id\":\"https://metadata.un.org/sdg/6\",\"score\":0.2}]},{\"doi\":\"https://doi.org/10.5555/unirise-idx-off\",\"cited_by_count\":3,\"fwci\":null,"
			+ "\"open_access\":{\"is_oa\":false,\"oa_status\":\"closed\",\"oa_url\":\"javascript:alert(1)\"}}]}";
		// Crossref (Retraction Watch): the "on" paper was retracted; OpenAlex alone flags the "off" paper.
		String notices = "{\"status\":\"ok\",\"message\":{\"items\":[{\"DOI\":\"10.5555/unirise-idx-on\",\"updated-by\":["
			+ "{\"DOI\":\"10.5555/correction-1\",\"type\":\"correction\",\"source\":\"publisher\",\"updated\":{\"date-parts\":[[2025,6,1]]}},"
			+ "{\"DOI\":\"10.5555/retraction-1\",\"type\":\"retraction\",\"source\":\"retraction-watch\",\"updated\":{\"date-parts\":[[2026,2,9]]}}]},"
			+ "{\"DOI\":\"10.5555/unirise-idx-disc\",\"updated-by\":[{\"type\":\"correction\",\"updated\":{\"date-parts\":[[2026,1,1]]}}]}]}}";
		String countsRetracted = counts.replace("\"cited_by_count\":3,", "\"cited_by_count\":3,\"is_retracted\":true,");
		lookup.useFetcher(url -> url.contains("api.crossref.org/works?filter=") ? notices : url.contains("works?filter=doi:") ? countsRetracted
			: url.contains("unirise-idx-on") ? (url.contains("crossref") ? cr.replace("ISSN\"]", "1234-5679\"]") : oa)
			: url.contains("unirise-idx-off") ? (url.contains("crossref") ? cr.replace("ISSN\"]", "0378-5955\"]") : oa)
			: url.contains("unirise-idx-disc") ? (url.contains("crossref") ? cr.replace("ISSN\"]", "2049-3630\"]") : oa) : null);
		Caller fac = faculty("a"), office = office();
		String pub = "{\"record\":{\"entryType\":\"Journal Article\",\"title\":\"Soil moisture sensing with low-cost probes\",\"venue\":\"Journal of Field Sensing\",\"year\":2025,\"doi\":\"DOI\","
			+ "\"indexing\":\"INDEX\",\"pdfName\":\"p.pdf\",\"authors\":[{\"kind\":\"Faculty\",\"code\":\"EMP1001\",\"name\":\"Faculty A\"}]},\"submit\":true}";
		String on = field(api.call("POST", "/api/records/publications", fac, pub.replace("DOI", "10.5555/unirise-idx-on").replace("INDEX", "Scopus")).body(), "result");
		String off = field(api.call("POST", "/api/records/publications", fac, pub.replace("DOI", "10.5555/unirise-idx-off").replace("INDEX", "Scopus")).body(), "result");
		String disc = field(api.call("POST", "/api/records/publications", fac, pub.replace("DOI", "10.5555/unirise-idx-disc").replace("INDEX", "Scopus + WoS")).body(), "result");
		Map<String, Object> checks = Map.of();
		for (int i = 0; i < 50 && !(checks.containsKey(on) && checks.containsKey(off) && checks.containsKey(disc)); i++) {
			Thread.sleep(200);
			checks = JSON.readValue(api.call("GET", "/api/office/approvals/publications/checks", office, null).body(), Map.class);
		}
		String onC = String.valueOf(checks.get(on)), offC = String.valueOf(checks.get(off)), discC = String.valueOf(checks.get(disc));
		assertTrue(onC.contains("status=Verified") && onC.contains("ok=true, name=Scopus indexing, detail=On the Scopus list as Journal of Field Sensing."), onC);
		assertTrue(offC.contains("status=Review") && offC.contains("ok=false, name=Scopus indexing, detail=ISSN 0378-5955 is not on the Scopus journal list"), offC);   // not accepted automatically
		assertTrue(discC.contains("status=Review") && discC.contains("Scopus discontinued Quick Results, International for quality reasons"), discC);
		assertTrue(discC.contains("ok=null, name=Web of Science indexing, detail=The Web of Science journal list isn't loaded yet"), discC);
		assertEquals("Approved", list(data(office), "publications").stream().filter(r -> on.equals(r.get("id"))).findFirst().orElseThrow().get("status"));
		assertEquals("Submitted", list(data(office), "publications").stream().filter(r -> off.equals(r.get("id"))).findFirst().orElseThrow().get("status"));

		// citations: counted from OpenAlex by DOI, carried on each publication for every role that sees it
		assertEquals(200, api.call("POST", "/api/office/approvals/publications/" + off + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		assertEquals(403, api.call("POST", "/api/office/citations/refresh", fac, null).statusCode());
		var refreshed = api.call("POST", "/api/office/citations/refresh", office, null);
		assertEquals(200, refreshed.statusCode(), refreshed.body());
		assertTrue(refreshed.body().contains("\"found\":2"), refreshed.body());
		var onRec = list(data(director()), "publications").stream().filter(r -> on.equals(r.get("id"))).findFirst().orElseThrow();
		assertEquals(12, ((Number) onRec.get("citedBy")).intValue());
		// impact from the same request: field-weighted impact, top 10%, citations per year, open access with its link
		assertEquals(2.46, ((Number) onRec.get("fwci")).doubleValue(), 0.0001);
		assertEquals(10, ((Number) onRec.get("citedTop")).intValue());
		assertEquals(0.93, ((Number) onRec.get("citePercentile")).doubleValue(), 0.0001);
		assertEquals(Map.of("2025", 5, "2026", 7), onRec.get("citesByYear"));
		assertEquals("green", onRec.get("oaStatus"));
		assertEquals("https://repo.example.org/p.pdf", onRec.get("oaUrl"));
		assertEquals(Map.of("name", "Soil Moisture and Remote Sensing", "subfield", "Earth-Surface Processes", "field", "Earth and Planetary Sciences", "domain", "Physical Sciences"), onRec.get("topic"));
		assertEquals(List.of(2), onRec.get("paperSdgs"));   // SDG 6 scored below OpenAlex's bar
		var offRec = list(data(office), "publications").stream().filter(r -> off.equals(r.get("id"))).findFirst().orElseThrow();
		assertEquals("closed", offRec.get("oaStatus"));
		assertFalse(offRec.containsKey("oaUrl") || offRec.containsKey("fwci") || offRec.containsKey("citedTop") || offRec.containsKey("citesByYear") || offRec.containsKey("topic") || offRec.containsKey("paperSdgs"), offRec.toString());   // nothing guessed; no unsafe link
		assertTrue(list(data(fac), "publications").stream().anyMatch(r -> off.equals(r.get("id")) && ((Number) r.get("citedBy")).intValue() == 3));
		assertFalse(list(data(fac), "publications").stream().anyMatch(r -> disc.equals(r.get("id")) && r.containsKey("citedBy")));   // OpenAlex has no count for it
		// research integrity (2026-12-17): Top-Level Management only; the flag is never on the publication rows
		assertEquals(403, api.call("GET", "/api/integrity", fac, null).statusCode());
		assertEquals(403, api.call("GET", "/api/integrity", office, null).statusCode());
		var integrity = api.call("GET", "/api/integrity", director(), null);
		for (int i = 0; i < 50 && !integrity.body().contains("\"recordId\""); i++) { Thread.sleep(200); integrity = api.call("GET", "/api/integrity", director(), null); }   // checked after the count, in the background
		assertEquals(200, integrity.statusCode(), integrity.body());
		List<Map<String, Object>> flagged = list(JSON.readValue(integrity.body(), Map.class), "flagged");
		var onFlag = flagged.stream().filter(f -> on.equals(f.get("recordId"))).findFirst().orElseThrow();
		assertEquals("retraction", onFlag.get("notice"));   // the retraction, not the earlier correction
		assertEquals("10.5555/retraction-1", onFlag.get("noticeDoi"));
		assertEquals("2026-02-09", onFlag.get("noticeDate"));
		assertEquals("retraction-watch", onFlag.get("source"));
		assertEquals("Soil moisture sensing with low-cost probes", onFlag.get("title"));
		var offFlag = flagged.stream().filter(f -> off.equals(f.get("recordId"))).findFirst().orElseThrow();
		assertEquals("openalex", offFlag.get("source"));
		assertEquals(true, offFlag.get("openAlexRetracted"));
		assertFalse(flagged.stream().anyMatch(f -> disc.equals(f.get("recordId"))), "a correction is not an integrity notice");
		assertFalse(integrity.body().contains("unirise-idx-disc"));
		assertTrue(integrity.body().contains("\"checkedAt\":\"") && integrity.body().contains("\"papersWithDoi\":"), integrity.body());
		for (Caller who : List.of(office, fac, director()))
			assertFalse(api.call("GET", "/api/data", who, null).body().contains("retraction"), "no role sees the flag in its data");
		// Crossref unreachable: the last result stays
		String countsNow = countsRetracted;
		lookup.useFetcher(url -> { if (url.contains("api.crossref.org")) throw new java.io.IOException("down"); return url.contains("works?filter=doi:") ? countsNow : null; });
		assertEquals(200, api.call("POST", "/api/office/citations/refresh", office, null).statusCode());
		Thread.sleep(1500);
		assertEquals(2, list(JSON.readValue(api.call("GET", "/api/integrity", director(), null).body(), Map.class), "flagged").size());

		lookup.useFetcher(url -> { throw new java.io.IOException("offline in tests"); });
	}

	@org.springframework.beans.factory.annotation.Autowired in.co.mentoredge.unirise.api.GrantReminders grantReminders;

	@Test
	void grantsEndingAreRemindedOnce() throws Exception { // 2026-12-15
		setup();
		Caller fac = faculty("e"), office = office();
		String grant = "{\"record\":{\"unit\":\"Indian Grant\",\"grantType\":\"Research Project\",\"enclosures\":[\"proposal.pdf\"],\"title\":\"Reminder test\",\"agency\":\"SERB\",\"appliedAmount\":100000,\"appliedDate\":\"2026-01-05\",\"durationMonths\":12,\"investigators\":[{\"kind\":\"Faculty\",\"code\":\"EMP1005\",\"name\":\"E\",\"role\":\"PI\",\"sharePct\":100}]},\"submit\":true}";
		String gid = field(api.call("POST", "/api/records/grants", fac, grant).body(), "result");
		assertEquals(200, api.call("POST", "/api/office/approvals/grants/" + gid + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/grants/" + gid + "/outcome", office, "{\"outcome\":\"Ongoing\",\"sanctionDate\":\"2026-02-01\",\"sanctionedAmount\":90000,\"receivedAmount\":0}").statusCode());
		// ends 1 Feb 2027 (sanction date + 12 months)
		int[] n = new int[1];
		java.util.function.Function<java.time.LocalDate, Integer> on = d -> { in.co.mentoredge.unirise.tenancy.TenantContext.run("abc", () -> n[0] = grantReminders.remind(d)); return n[0]; };
		assertEquals(0, (int) on.apply(java.time.LocalDate.of(2026, 11, 1)));                  // more than 60 days before: nothing yet
		assertTrue(on.apply(java.time.LocalDate.of(2026, 12, 15)) >= 1);                       // within 60 days
		assertTrue(api.call("GET", "/api/notifications", fac, null).body().contains("Grant ending soon: " + gid));
		assertTrue(api.call("GET", "/api/notifications", office, null).body().contains("Grant ending soon: " + gid));
		on.apply(java.time.LocalDate.of(2026, 12, 20));                                         // again: not repeated
		assertEquals(1, api.call("GET", "/api/notifications", fac, null).body().split("Grant ending soon: " + gid, -1).length - 1);
		on.apply(java.time.LocalDate.of(2027, 2, 3));                                           // past the end date
		assertTrue(api.call("GET", "/api/notifications", fac, null).body().contains("Grant period over: " + gid));
		on.apply(java.time.LocalDate.of(2027, 2, 4));
		assertEquals(1, api.call("GET", "/api/notifications", fac, null).body().split("Grant period over: " + gid, -1).length - 1);
		// a completed grant is not reminded about
		assertEquals(200, api.call("POST", "/api/office/approvals/grants/" + gid + "/outcome", office, "{\"outcome\":\"Completed\",\"sanctionDate\":\"2026-02-01\",\"sanctionedAmount\":90000,\"receivedAmount\":90000}").statusCode());
		on.apply(java.time.LocalDate.of(2027, 1, 20));
		assertEquals(1, api.call("GET", "/api/notifications", fac, null).body().split("Grant ending soon: " + gid, -1).length - 1);
	}

	@Test
	void fieldLimitsAreCheckedOnTheServer() throws Exception { // 2026-12-08: the same bounds as the website's forms
		setup();
		Caller fac = faculty("a");
		String fdp = "{\"record\":{\"role\":\"Attended\",\"programmeType\":\"FDP\",\"title\":\"Limits FDP\",\"organiser\":\"NPTEL\",\"mode\":\"Online\",\"level\":\"National\","
			+ "\"fromDate\":\"2026-08-01\",\"toDate\":\"2026-08-05\",\"hours\":30,\"certificateName\":\"c.pdf\"},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/fdps", fac, fdp.replace("2026-08-01", "1949-08-01")).statusCode());   // from 1950
		assertEquals(400, api.call("POST", "/api/records/fdps", fac, fdp.replace("2026-08-05", "2026-02-30")).statusCode());   // a real date
		assertEquals(400, api.call("POST", "/api/records/fdps", fac, fdp.replace("\"hours\":30", "\"hours\":51")).statusCode()); // over 10 hours a day
		assertEquals(400, api.call("POST", "/api/records/fdps", fac, fdp.replace("c.pdf", "")).statusCode());                // certificate to submit
		assertTrue(field(api.call("POST", "/api/records/fdps", fac, fdp).body(), "result").startsWith("FDP"));
		String award = "{\"record\":{\"category\":\"Award\",\"title\":\"Limits award\",\"awardedBy\":\"IEEE\",\"level\":\"National\",\"awardDate\":\"2026-08-01\",\"certificateName\":\"a.pdf\",\"prizeAmount\":20000000000},\"submit\":false}";
		assertEquals(400, api.call("POST", "/api/records/awards", fac, award).statusCode());                                       // over ₹1,000 crore
		String bio = "{\"biodata\":{\"dob\":\"2015-01-01\"},\"contact\":{\"email\":\"a@abc.edu.in\"},\"submit\":true}";
		var r = api.call("POST", "/api/profile-changes", fac, bio);
		assertEquals(400, r.statusCode(), r.body());
		assertTrue(r.body().contains("between 25 and 80"), r.body());
	}

	@Test
	void intellectualPropertyIsEnteredApprovedAndThenVisibleToManagement() throws Exception {
		setup();
		Caller fac = faculty("c"), office = office(), dean = director();
		String ip = "{\"record\":{\"ipType\":\"Patent\",\"title\":\"Ported sensor\",\"description\":\"A soil moisture probe\",\"stage\":\"Filed\",\"applicationNumber\":\"PORT-2026-001\","
			+ "\"filingDate\":\"2026-03-01\",\"office\":\"IPO India\",\"owner\":\"University\",\"documentName\":\"receipt.pdf\",\"declared\":true},\"submit\":true}";
		assertEquals(400, api.call("POST", "/api/records/ipr", fac, ip.replace(",\"declared\":true", "")).statusCode());          // declaration needed to submit
		assertEquals(400, api.call("POST", "/api/records/ipr", fac, ip.replace("\"Patent\"", "\"Recipe\"")).statusCode());
		String id = field(api.call("POST", "/api/records/ipr", fac, ip).body(), "result");
		assertTrue(id.startsWith("IPR"), id);
		assertEquals(400, api.call("POST", "/api/records/ipr", fac, ip.replace("Ported sensor", "Second")).statusCode());            // same application number
		assertFalse(api.call("GET", "/api/data", dean, null).body().contains(id));
		assertEquals(200, api.call("POST", "/api/office/approvals/ipr/" + id + "/start", office, null).statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/ipr/" + id + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		assertTrue(list(data(dean), "ipr").stream().anyMatch(r -> id.equals(r.get("id"))));
	}

	@Test
	void managementCannotAddOrEditFacultyOrProfilesOrEnterRecords() throws Exception {
		setup();
		Caller dean = director();
		assertEquals(403, api.call("POST", "/api/faculty", dean, "{}").statusCode());
		assertEquals(403, api.call("PUT", "/api/faculty/EMP1001", dean, "{\"name\":\"X\"}").statusCode());
		assertEquals(403, api.call("POST", "/api/profile-changes", dean, "{\"biodata\":{},\"contact\":{},\"submit\":true}").statusCode());
		assertEquals(403, api.call("PUT", "/api/biodata/EMP1001", dean, "{}").statusCode());
		assertEquals(403, api.call("POST", "/api/records/fdps", dean, fdp("By management")).statusCode());
		assertEquals(403, api.call("POST", "/api/notices", dean, "{\"title\":\"x\"}").statusCode());
	}

	@Test
	void selfRegistrationIsClosed() throws Exception {
		setup();
		var r = api.call("POST", "/api/register", Caller.NOBODY, "{\"email\":\"new@abc.edu.in\",\"password\":\"Passw0rd!\",\"institutionId\":\"abc\",\"role\":\"faculty\"}");
		assertTrue(r.statusCode() == 401 || r.statusCode() == 404, "status " + r.statusCode());
		assertEquals(401, api.login("new@abc.edu.in", "Passw0rd!").statusCode());
	}

	@Test
	void aSuspendedInstitutionCannotBeUsedEvenWithAnOpenSession() throws Exception {
		setup();
		Caller vc = api.signIn("vc@xyz.ac.in", "Admin@1234");
		var status = TestApi.HTTP.send(java.net.http.HttpRequest.newBuilder(URI.create(api.url("/api/platform/tenants/xyz/status"))).header("X-Admin-Key", TestApi.OPERATOR)
			.header("Content-Type", "application/json").POST(java.net.http.HttpRequest.BodyPublishers.ofString("{\"status\":\"suspended\",\"reason\":\"test\"}")).build(), HttpResponse.BodyHandlers.ofString());
		assertTrue(status.statusCode() < 300, status.body());
		try {
			int open = api.call("GET", "/api/data", vc, null).statusCode();
			assertTrue(open == 401 || open == 403, "an open session is refused once the institution is suspended: " + open);
			var refused = api.login("vc@xyz.ac.in", "Admin@1234");
			assertEquals(403, refused.statusCode());
			assertTrue(refused.body().contains("suspended"), refused.body());
			assertEquals(401, api.login("vc@xyz.ac.in", "wrong-password1").statusCode()); // nothing revealed with a wrong password
		} finally {
			TestApi.HTTP.send(java.net.http.HttpRequest.newBuilder(URI.create(api.url("/api/platform/tenants/xyz/status"))).header("X-Admin-Key", TestApi.OPERATOR)
				.header("Content-Type", "application/json").POST(java.net.http.HttpRequest.BodyPublishers.ofString("{\"status\":\"sandbox\",\"reason\":\"test over\"}")).build(), HttpResponse.BodyHandlers.ofString());
		}
		assertEquals(200, api.login("vc@xyz.ac.in", "Admin@1234").statusCode());
	}

	@Test
	@SuppressWarnings("unchecked")
	void theOfficeAddsItsOwnFieldsAndTheyAreCheckedOnEveryEntry() throws Exception {
		setup();
		Caller office = office(), fac = faculty("c");
		Map<String, Object> settings = (Map<String, Object>) data(office).get("settings");
		java.util.function.Function<Object, Integer> put = (cf) -> {
			try { var copy = new java.util.LinkedHashMap<>(settings); copy.put("customFields", cf); return api.call("PUT", "/api/settings", office, JSON.writeValueAsString(copy)).statusCode(); }
			catch (Exception e) { throw new RuntimeException(e); }
		};
		assertEquals(400, put.apply(Map.of("fdps", List.of(Map.of("label", "Odd", "type", "colour")))));
		assertEquals(400, put.apply(Map.of("fdps", List.of(Map.of("label", "Pick one", "type", "choice", "options", List.of())))));
		assertEquals(400, put.apply(Map.of("fdps", java.util.Collections.nCopies(11, Map.of("label", "X", "type", "text")))));
		assertEquals(200, put.apply(Map.of("fdps", List.of(
			Map.of("label", "Funding source code", "type", "text", "required", true),
			Map.of("label", "Hours certified", "type", "number"),
			Map.of("label", "Verified", "type", "choice", "options", List.of("Yes", "No"))))));
		var defs = (List<Map<String, Object>>) ((Map<String, Object>) ((Map<String, Object>) data(fac).get("settings")).get("customFields")).get("fdps");
		assertEquals(List.of("funding_source_code", "hours_certified", "verified"), defs.stream().map(d -> d.get("id")).toList());
		try {
			var missing = api.call("POST", "/api/records/fdps", fac, fdp("Custom fields"));
			assertEquals(400, missing.statusCode());
			assertTrue(missing.body().contains("Funding source code is required."), missing.body());
			String with = fdp("Custom fields").replace("\"certificateName\":\"c.pdf\"}", "\"certificateName\":\"c.pdf\",\"custom\":{\"funding_source_code\":\" DST-42 \",\"hours_certified\":\"12.5\",\"verified\":\"Maybe\",\"made_up\":\"x\"}}");
			String id = field(api.call("POST", "/api/records/fdps", fac, with).body(), "result");
			var rec = list(data(office), "fdps").stream().filter(r -> id.equals(r.get("id"))).findFirst().orElseThrow();
			assertEquals(Map.of("funding_source_code", "DST-42", "hours_certified", 12.5), rec.get("custom"), "trimmed, typed; a wrong choice and an unknown field are dropped");
		} finally {
			put.apply(Map.of());
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	void theOfficeRewordsTheOptionListsThatAreSafeToChange() throws Exception {
		setup();
		Caller office = office(), fac = faculty("c");
		Map<String, Object> settings = (Map<String, Object>) data(office).get("settings");
		var copy = new java.util.LinkedHashMap<>(settings);
		copy.put("lists", Map.of("grantTypes", List.of(" Research Project ", "Seed Grant", "", "Seed Grant"), "publicationTypes", List.of("Poem"), "designations", List.of()));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(copy)).statusCode());
		var lists = (Map<String, Object>) ((Map<String, Object>) data(fac).get("settings")).get("lists");
		assertEquals(Map.of("grantTypes", List.of("Research Project", "Seed Grant")), lists, "trimmed, no blanks or repeats; unknown lists ignored; an empty list means the default");
		copy.put("lists", Map.of("fdpTypes", java.util.stream.IntStream.range(0, 51).mapToObj(n -> "Type " + n).toList()));
		assertEquals(400, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(copy)).statusCode());
		copy.put("lists", Map.of());
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(copy)).statusCode());
	}
}
