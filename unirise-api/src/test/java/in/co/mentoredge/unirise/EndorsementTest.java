package in.co.mentoredge.unirise;

import static in.co.mentoredge.unirise.TestApi.field;
import static org.junit.jupiter.api.Assertions.*;

import in.co.mentoredge.unirise.TestApi.Caller;
import in.co.mentoredge.unirise.TestApi.Institution;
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
 * Endorsement before approval (2026-12-01): the Head of Department, then the Dean, then the Office of Research. A step
 * with nobody named is skipped; a returned entry goes round again from the start.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false" })
class EndorsementTest {
	static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:16");
	static final JsonMapper JSON = JsonMapper.builder().build();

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

	static String book(String code, String name, String title) {
		return "{\"record\":{\"entryType\":\"Book\",\"title\":\"" + title + "\",\"venue\":\"P\",\"year\":2024,\"authors\":[{\"kind\":\"Faculty\",\"code\":\"" + code + "\",\"name\":\"" + name + "\"}]},\"submit\":true}";
	}

	String queue(Caller c) throws Exception { return api.call("GET", "/api/endorsements", c, null).body(); }

	@Test
	void headOfDepartmentThenDeanThenOffice() throws Exception {
		api = new TestApi(port);
		Institution abc = api.provision("abc", "office@abc.example");
		Caller office = api.signIn(abc.officeEmail(), abc.officePassword());
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Physics\"}");
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Chemistry\"}");
		Caller asha = api.faculty(office, "Asha Rao", "asha@abc.example", "ABC001", "Physics");
		Caller ravi = api.faculty(office, "Ravi Iyer", "ravi@abc.example", "ABC002", "Chemistry");
		String[] hodAcc = api.createUser(office, "management", "Prof. Head", "hod@abc.example", null, null);
		String[] deanAcc = api.createUser(office, "management", "Prof. Dean", "dean@abc.example", null, null);
		Caller hod = api.signIn("hod@abc.example", hodAcc[1]), dean = api.signIn("dean@abc.example", deanAcc[1]);

		@SuppressWarnings("unchecked") Map<String, Object> settings = (Map<String, Object>) JSON.readValue(api.call("GET", "/api/data", office, null).body(), Map.class).get("settings");
		settings.put("schools", List.of(Map.of("name", "School of Science", "departments", List.of("Physics", "Chemistry"))));
		// Only active management accounts can endorse.
		settings.put("approvals", Map.of("steps", Map.of("publications", List.of("dean", "hod")), "hods", Map.of("Physics", "999"), "deans", Map.of()));
		assertTrue(api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).body().contains("must be an active Top-Level Management account"));
		settings.put("approvals", Map.of("steps", Map.of("publications", List.of("dean", "hod"), "nonsense", List.of("hod")), "hods", Map.of("Physics", hodAcc[0]), "deans", Map.of("School of Science", deanAcc[0])));
		assertEquals(200, api.call("PUT", "/api/settings", office, JSON.writeValueAsString(settings)).statusCode());
		assertTrue(api.call("GET", "/api/data", asha, null).body().contains("\"steps\":{\"publications\":[\"hod\",\"dean\"]}"), "steps kept in order: HoD, then Dean");

		// Submitted: the Head of Department is told, and the entry waits for them; the Office cannot approve yet.
		String id = field(api.call("POST", "/api/records/publications", asha, book("ABC001", "Asha Rao", "Endorsed book")).body(), "result");
		assertTrue(queue(hod).contains("\"id\":\"" + id + "\"") && queue(hod).contains("\"step\":\"Head of Department\"") && queue(hod).contains("\"facultyName\":\"Asha Rao\""), queue(hod));
		assertFalse(queue(dean).contains(id), "not the Dean's turn yet");
		assertTrue(api.call("GET", "/api/notifications", hod, null).body().contains("Endorsement needed: publication " + id));
		var early = api.call("POST", "/api/office/approvals/publications/" + id + "/review", office, "{\"decision\":\"Approved\"}");
		assertEquals(400, early.statusCode());
		assertTrue(early.body().contains("waiting for endorsement by the Head of Department (Prof. Head)"), early.body());

		// Only the person a step waits for acts; returning needs a remark.
		assertEquals(403, api.call("POST", "/api/endorsements/publications/" + id, dean, "{\"decision\":\"Endorse\"}").statusCode());
		assertEquals(403, api.call("POST", "/api/endorsements/publications/" + id, asha, "{\"decision\":\"Endorse\"}").statusCode());
		assertEquals(400, api.call("POST", "/api/endorsements/publications/" + id, hod, "{\"decision\":\"Return\",\"remark\":\"\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/endorsements/publications/" + id, hod, "{\"decision\":\"Endorse\",\"remark\":\"Fine\"}").statusCode());
		assertFalse(queue(hod).contains(id));
		assertTrue(queue(dean).contains("\"id\":\"" + id + "\"") && queue(dean).contains("\"step\":\"Dean\""), queue(dean));

		// The Dean returns it: back to the faculty member with the remark.
		assertEquals(200, api.call("POST", "/api/endorsements/publications/" + id, dean, "{\"decision\":\"Return\",\"remark\":\"Add the ISBN\"}").statusCode());
		String mine = api.call("GET", "/api/data", asha, null).body();
		assertTrue(mine.contains("\"action\":\"Returned by Dean\"") && mine.contains("Add the ISBN"), "the history shows who returned it and why");
		assertTrue(api.call("GET", "/api/notifications", asha, null).body().contains("Changes requested: publication " + id));
		assertEquals(400, api.call("POST", "/api/endorsements/publications/" + id, dean, "{\"decision\":\"Endorse\"}").statusCode(), "no longer waiting");

		// Resubmitted: round again from the Head of Department; then the Office is told and approves.
		@SuppressWarnings("unchecked") List<Map<String, Object>> pubs = (List<Map<String, Object>>) JSON.readValue(mine, Map.class).get("publications");
		Map<String, Object> rec = new java.util.LinkedHashMap<>(pubs.stream().filter(p -> id.equals(p.get("id"))).findFirst().orElseThrow());
		assertEquals(200, api.call("POST", "/api/records/publications", asha, JSON.writeValueAsString(Map.of("record", rec, "submit", true))).statusCode());
		assertTrue(queue(hod).contains(id) && !queue(dean).contains(id), "endorsements count from the latest submission");
		assertEquals(200, api.call("POST", "/api/endorsements/publications/" + id, hod, "{\"decision\":\"Endorse\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/endorsements/publications/" + id, dean, "{\"decision\":\"Endorse\"}").statusCode());
		assertTrue(api.call("GET", "/api/notifications", office, null).body().contains("Endorsed: publication " + id));
		assertEquals(200, api.call("POST", "/api/office/approvals/publications/" + id + "/review", office, "{\"decision\":\"Approved\"}").statusCode());

		// Chemistry has no Head named: that step is skipped and the entry goes straight to the Dean.
		String id2 = field(api.call("POST", "/api/records/publications", ravi, book("ABC002", "Ravi Iyer", "Skipped step")).body(), "result");
		assertFalse(queue(hod).contains(id2));
		assertTrue(queue(dean).contains(id2));
		// A kind without steps goes straight to the Office, as before.
		assertEquals(200, api.call("POST", "/api/endorsements/publications/" + id2, dean, "{\"decision\":\"Endorse\"}").statusCode());
		assertEquals(200, api.call("POST", "/api/office/approvals/publications/" + id2 + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		assertTrue(api.call("GET", "/api/endorsements", office, null).body().contains("\"entries\":[]"), "the Office has no endorsement queue");
	}
}
