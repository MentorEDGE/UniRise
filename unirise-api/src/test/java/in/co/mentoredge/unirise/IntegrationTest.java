package in.co.mentoredge.unirise;

import static in.co.mentoredge.unirise.TestApi.field;
import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import in.co.mentoredge.unirise.TestApi.Caller;
import in.co.mentoredge.unirise.TestApi.Institution;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Links to other systems (2026-12-01): integration keys made by the Office (read, or read and sync faculty), syncing
 * faculty from an HR system, exporting changed records, and signed webhooks to a receiver on this machine.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false",
	"app.webhooks.allow-private-hosts=true", "app.webhooks.retry-scale-ms=5" })
class IntegrationTest {
	static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:16");
	/** What the institution's system received: headers and body. */
	record Hit(String event, String timestamp, String signature, String body) {}
	static final List<Hit> HITS = new CopyOnWriteArrayList<>();
	static final AtomicInteger FAIL_NEXT = new AtomicInteger();
	static HttpServer receiver;

	@DynamicPropertySource
	static void props(DynamicPropertyRegistry r) {
		PG.start();
		r.add("app.control.url", PG::getJdbcUrl);
		r.add("app.control.user", PG::getUsername);
		r.add("app.control.password", PG::getPassword);
		r.add("app.tenants.host", PG::getHost);
		r.add("app.tenants.port", () -> PG.getMappedPort(5432));
	}

	@AfterAll
	static void stopReceiver() { if (receiver != null) receiver.stop(0); }

	@Value("${local.server.port}") int port;
	TestApi api;

	HitList hits() { return new HitList(); }
	static final class HitList {
		Hit waitFor(String event, int after) throws InterruptedException {
			for (int i = 0; i < 100; i++) {
				var h = HITS.stream().skip(after).filter(x -> x.event().equals(event)).findFirst();
				if (h.isPresent()) return h.get();
				Thread.sleep(50);
			}
			return fail("no " + event + " delivery");
		}
	}

	static String hmac(String secret, String text) throws Exception {
		Mac mac = Mac.getInstance("HmacSHA256");
		mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
		return HexFormat.of().formatHex(mac.doFinal(text.getBytes(StandardCharsets.UTF_8)));
	}

	Caller key(String k) { return new Caller(k, null); }

	@Test
	void keysSyncExportAndWebhooks() throws Exception {
		api = new TestApi(port);
		receiver = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		receiver.createContext("/hook", ex -> {
			String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
			int code = FAIL_NEXT.getAndUpdate(x -> Math.max(0, x - 1)) > 0 ? 500 : 204;
			if (code == 204) HITS.add(new Hit(ex.getRequestHeaders().getFirst("X-UniRise-Event"), ex.getRequestHeaders().getFirst("X-UniRise-Timestamp"), ex.getRequestHeaders().getFirst("X-UniRise-Signature"), body));
			ex.sendResponseHeaders(code, -1);
			ex.close();
		});
		receiver.start();

		Institution abc = api.provision("abc", "office@abc.example");
		Caller office = api.signIn(abc.officeEmail(), abc.officePassword());
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Physics\"}");
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Chemistry\"}");

		// The Office makes a read key and a sync key; each is shown once.
		assertEquals(400, api.call("POST", "/api/office/integrations/keys", office, "{\"name\":\"HR\",\"scope\":\"full\"}").statusCode());
		var r1 = api.call("POST", "/api/office/integrations/keys", office, "{\"name\":\"Research portal\",\"scope\":\"read\"}");
		assertEquals(200, r1.statusCode(), r1.body());
		String readKey = field(r1.body(), "key");
		String syncKey = field(api.call("POST", "/api/office/integrations/keys", office, "{\"name\":\"HR system\",\"scope\":\"sync\"}").body(), "key");
		assertTrue(readKey.startsWith("ur_") && syncKey.startsWith("ur_"));
		String overview = api.call("GET", "/api/office/integrations", office, null).body();
		assertTrue(overview.contains("\"name\":\"Research portal\"") && overview.contains("\"scope\":\"sync\"") && !overview.contains(readKey), overview);

		// A read key reads; it cannot change anything or manage keys. Keys cannot manage keys at all.
		assertEquals(200, api.call("GET", "/api/integration/faculty", key(readKey), null).statusCode());
		assertEquals(403, api.call("PUT", "/api/integration/faculty", key(readKey), "{\"faculty\":[]}").statusCode());
		assertEquals(403, api.call("PUT", "/api/settings", key(readKey), "{}").statusCode());
		assertEquals(403, api.call("GET", "/api/office/integrations", key(syncKey), null).statusCode());
		assertEquals(403, api.call("POST", "/api/office/integrations/keys", key(abc.apiKey()), "{\"name\":\"x\",\"scope\":\"read\"}").statusCode());
		assertEquals(403, api.call("POST", "/api/office/users", key(syncKey), "{}").statusCode(), "a sync key changes only faculty, through /api/integration");
		assertEquals(403, api.call("GET", "/api/office/users", key(readKey), null).statusCode(), "a read key reads only the integration API");
		assertEquals(403, api.call("GET", "/api/data", key(readKey), null).statusCode(), "a read key reads only the integration API");

		// HR sync: a dry run changes nothing; then the people are created, updated and marked as left.
		String people = "{\"faculty\":[{\"employeeCode\":\"HR001\",\"name\":\"Asha Rao\",\"email\":\"asha@abc.example\",\"department\":\"physics\",\"designation\":\"Professor\"},"
			+ "{\"employeeCode\":\"HR002\",\"name\":\"Ravi Iyer\",\"email\":\"ravi@abc.example\",\"department\":\"Chemistry\"},"
			+ "{\"employeeCode\":\"HR003\",\"name\":\"X\",\"email\":\"x@abc.example\",\"department\":\"Botany\"}],\"createAccounts\":true,\"dryRun\":true}";
		var dry = api.call("PUT", "/api/integration/faculty", key(syncKey), people);
		assertEquals(200, dry.statusCode(), dry.body());
		assertTrue(dry.body().contains("\"created\":2") && dry.body().contains("\"error\":1") && dry.body().contains("Unknown department “Botany”"), dry.body());
		assertFalse(api.call("GET", "/api/integration/faculty", key(readKey), null).body().contains("HR001"), "a dry run changes nothing");
		var real = api.call("PUT", "/api/integration/faculty", key(syncKey), people.replace("\"dryRun\":true", "\"dryRun\":false"));
		assertTrue(real.body().contains("\"created\":2"), real.body());
		String fac = api.call("GET", "/api/integration/faculty", key(readKey), null).body();
		assertTrue(fac.contains("\"id\":\"HR001\"") && fac.contains("\"department\":\"Physics\""), fac);
		assertTrue(api.call("PUT", "/api/integration/faculty", key(syncKey), people.replace("\"dryRun\":true", "\"dryRun\":false")).body().contains("\"unchanged\":2"), "the same list again changes nothing");
		var upd = api.call("PUT", "/api/integration/faculty", key(syncKey), "{\"faculty\":[{\"employeeCode\":\"HR001\",\"designation\":\"Dean\",\"department\":\"Chemistry\"},"
			+ "{\"employeeCode\":\"HR002\",\"active\":false,\"exitReason\":\"Retired\",\"exitDate\":\"" + java.time.LocalDate.now() + "\"},{\"employeeCode\":\"HR404\",\"name\":\"Nobody\"}]}");
		assertTrue(upd.body().contains("\"changed\":[\"designation\",\"department\"]") && upd.body().contains("\"changed\":[\"left\"]") && upd.body().contains("\"missing\":1"), upd.body());
		fac = api.call("GET", "/api/integration/faculty", key(readKey), null).body();
		assertTrue(fac.contains("\"exitReason\":\"Retired\""), fac);
		String audit = api.call("GET", "/api/office/audit", office, null).body();
		assertTrue(audit.contains("Integration: HR system") && audit.contains("Faculty synced from another system"), "the audit log names the key's system");

		// The webhook: set with a secret shown once; deliveries are signed and retried.
		String url = "http://127.0.0.1:" + receiver.getAddress().getPort() + "/hook";
		assertEquals(400, api.call("PUT", "/api/office/integrations/webhook", office, "{\"url\":\"" + url + "\",\"events\":[]}").statusCode());
		var set = api.call("PUT", "/api/office/integrations/webhook", office, "{\"url\":\"" + url + "\",\"events\":[\"record.submitted\",\"record.approved\",\"nonsense\"]}");
		String secret = field(set.body(), "secret");
		assertTrue(secret.startsWith("whsec_"), set.body());
		assertFalse(api.call("PUT", "/api/office/integrations/webhook", office, "{\"url\":\"" + url + "\",\"events\":[\"record.submitted\",\"record.approved\"]}").body().contains("whsec_"), "the secret is shown once");
		var ping = api.call("POST", "/api/office/integrations/webhook/test", office, null);
		assertTrue(ping.body().contains("\"delivered\":true"), ping.body());
		assertFalse(ping.body().contains("statusCode"), "the Office learns whether it worked, not the receiver's status");

		Caller asha = api.signIn("asha@abc.example", resetPassword(office, "asha@abc.example"));
		int n = HITS.size();
		String rec = "{\"record\":{\"entryType\":\"Book\",\"title\":\"Hooked book\",\"venue\":\"P\",\"year\":2024,\"authors\":[{\"kind\":\"Faculty\",\"code\":\"HR001\",\"name\":\"Asha Rao\"}]},\"submit\":true}";
		String id = field(api.call("POST", "/api/records/publications", asha, rec).body(), "result");
		Hit sub = hits().waitFor("record.submitted", n);
		assertEquals("sha256=" + hmac(secret, sub.timestamp() + "." + sub.body()), sub.signature(), "signed with the secret");
		assertTrue(sub.body().contains("\"recordId\":\"" + id + "\"") && sub.body().contains("\"institution\":\"abc\"") && sub.body().contains("\"title\":\"Hooked book\""), sub.body());
		FAIL_NEXT.set(1); // the receiver is down for the first try
		n = HITS.size();
		assertEquals(200, api.call("POST", "/api/office/approvals/publications/" + id + "/review", office, "{\"decision\":\"Approved\"}").statusCode());
		Hit ok = hits().waitFor("record.approved", n);
		assertTrue(ok.body().contains("\"status\":\"Approved\""), ok.body());
		Thread.sleep(200);
		String log = api.call("GET", "/api/office/integrations", office, null).body();
		assertTrue(log.contains("\"event\":\"record.approved\",\"attempt\":2,\"statusCode\":204") && log.contains("\"attempt\":1,\"statusCode\":500"), "a failed delivery is tried again: " + log);

		// Records export: approved records changed since a moment.
		var all = api.call("GET", "/api/integration/records?kind=publications", key(readKey), null);
		assertTrue(all.body().contains("\"id\":\"" + id + "\"") && all.body().contains("\"more\":false"), all.body());
		String updatedAt = all.body().replaceAll("(?s).*\"updatedAt\":\"([^\"]+)\".*", "$1");
		assertFalse(api.call("GET", "/api/integration/records?kind=publications&since=" + updatedAt, key(readKey), null).body().contains(id), "nothing changed since");
		assertEquals(400, api.call("GET", "/api/integration/records?kind=nonsense", key(readKey), null).statusCode());

		// Revoking a key stops it at once.
		String keyId = api.call("GET", "/api/office/integrations", office, null).body().replaceAll("(?s).*\\{\"id\":\"(\\d+)\",\"name\":\"Research portal\".*", "$1");
		assertEquals(200, api.call("POST", "/api/office/integrations/keys/" + keyId + "/revoke", office, null).statusCode());
		assertEquals(401, api.call("GET", "/api/integration/faculty", key(readKey), null).statusCode());
	}

	/** A temporary password for an account, from the Office (the account was made by the HR sync). */
	String resetPassword(Caller office, String email) throws Exception {
		String users = api.call("GET", "/api/office/users", office, null).body();
		String uid = users.replaceAll("(?s).*\\{\"id\":\"(\\d+)\",[^}]*\"email\":\"" + java.util.regex.Pattern.quote(email) + "\".*", "$1");
		return field(api.call("POST", "/api/office/users/" + uid + "/reset-password", office, null).body(), "temporaryPassword");
	}

	@Test
	void webhookAddressesOnPrivateNetworksAreRefused() {
		var w = new in.co.mentoredge.unirise.api.WebhooksProbe();
		assertNull(w.problem("https://8.8.8.8/hook"));
		assertNotNull(w.problem("http://8.8.8.8/hook"), "https only");
		for (String bad : List.of("https://127.0.0.1/x", "https://10.1.2.3/x", "https://192.168.1.10/x", "https://172.16.5.4/x", "https://169.254.169.254/latest/meta-data", "https://100.64.0.1/x", "https://[::1]/x", "https://[fd00::1]/x", "https://user:pw@8.8.8.8/x"))
			assertNotNull(w.problem(bad), bad);
	}
}
