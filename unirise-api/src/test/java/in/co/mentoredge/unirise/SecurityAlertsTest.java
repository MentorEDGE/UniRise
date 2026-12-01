package in.co.mentoredge.unirise;

import static in.co.mentoredge.unirise.TestApi.field;
import static org.junit.jupiter.api.Assertions.*;

import in.co.mentoredge.unirise.TestApi.Caller;
import in.co.mentoredge.unirise.TestApi.Institution;
import in.co.mentoredge.unirise.tenancy.TenantContext;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import software.amazon.awssdk.services.sesv2.SesV2Client;
import software.amazon.awssdk.services.sesv2.model.SendEmailRequest;
import software.amazon.awssdk.services.sesv2.model.SendEmailResponse;

/**
 * Security alert emails (2026-12-01), through a stand-in for SES: a sign-in from a new device, a password changed or
 * reset, two-step sign-in turned on, off or reset, and new recovery codes are emailed to the person, from the
 * institution's own Office of Research address. No email for a known device, an account's first device, replacing a
 * temporary password, or a sample-data account; never a password in an email.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false",
	"app.mail.from=UniRise <no-reply@dev.example>", "app.mail.site-url=https://site.example/", "spring.main.allow-bean-definition-overriding=true" })
class SecurityAlertsTest {
	static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:16");
	static final List<SendEmailRequest> SENT = new CopyOnWriteArrayList<>();
	static final String CHROME_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
	static final String SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

	@TestConfiguration
	static class FakeSes {
		@Bean
		SesV2Client sesV2Client() {
			return new SesV2Client() {
				@Override public String serviceName() { return "ses"; }
				@Override public void close() {}
				@Override public SendEmailResponse sendEmail(SendEmailRequest r) { SENT.add(r); return SendEmailResponse.builder().messageId("m-" + SENT.size()).build(); }
				@Override public software.amazon.awssdk.services.sesv2.model.GetEmailIdentityResponse getEmailIdentity(software.amazon.awssdk.services.sesv2.model.GetEmailIdentityRequest r) {
					return software.amazon.awssdk.services.sesv2.model.GetEmailIdentityResponse.builder().verifiedForSendingStatus(true)
						.dkimAttributes((d) -> d.tokens("tok1", "tok2", "tok3").status("SUCCESS")).build();
				}
				@Override public software.amazon.awssdk.services.sesv2.model.CreateEmailIdentityResponse createEmailIdentity(software.amazon.awssdk.services.sesv2.model.CreateEmailIdentityRequest r) {
					return software.amazon.awssdk.services.sesv2.model.CreateEmailIdentityResponse.builder().build();
				}
			};
		}
	}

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
	@Autowired @Qualifier("tenantJdbc") JdbcClient tenant;
	TestApi api;

	/** A browser: its device cookie (empty until the first sign-in) and user agent. */
	static final class Browser {
		final String userAgent;
		String device;
		Browser(String userAgent) { this.userAgent = userAgent; }
	}

	/** Signs in from this browser the way a real one does: the device cookie goes along and is kept. */
	Caller signIn(Browser b, String email, String password) throws Exception {
		var req = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/login")).header("Content-Type", "application/json").header("X-RDMS", "1")
			.header("User-Agent", b.userAgent).POST(HttpRequest.BodyPublishers.ofString("{\"email\":\"" + email + "\",\"password\":\"" + password + "\"}"));
		if (b.device != null) req.header("Cookie", "unirise_device=" + b.device);
		var r = TestApi.HTTP.send(req.build(), HttpResponse.BodyHandlers.ofString());
		assertEquals(200, r.statusCode(), r.body());
		String set = r.headers().allValues("Set-Cookie").stream().filter(h -> h.startsWith("unirise_device=")).findFirst().orElseThrow();
		assertTrue(set.contains("HttpOnly") && set.contains("SameSite=Strict") && set.contains("Max-Age="), set);
		b.device = set.substring("unirise_device=".length(), set.indexOf(';'));
		return new Caller(null, TestApi.sessionCookie(r));
	}

	/** Emails to this address sent after `before`, waiting briefly (they are sent in the background). */
	List<SendEmailRequest> mailTo(String email, int before, int atLeast) throws Exception {
		for (int i = 0; i < 50; i++) {
			var l = SENT.stream().skip(before).filter(r -> r.destination().toAddresses().contains(email)).toList();
			if (l.size() >= atLeast) return l;
			Thread.sleep(100);
		}
		return SENT.stream().skip(before).filter(r -> r.destination().toAddresses().contains(email)).toList();
	}

	static String subject(SendEmailRequest m) { return m.content().simple().subject().data(); }
	static String body(SendEmailRequest m) { return m.content().simple().body().text().data(); }

	/** Exactly one email, with this subject, from the Office of Research's own address. */
	SendEmailRequest one(String email, int before, String subject) throws Exception {
		var l = mailTo(email, before, 1);
		Thread.sleep(300); // nothing else should follow
		l = mailTo(email, before, 1);
		assertEquals(1, l.size(), l.stream().map(SecurityAlertsTest::subject).toList().toString());
		assertEquals(subject, subject(l.get(0)));
		assertTrue(l.get(0).fromEmailAddress().contains("<research@abc.example>"), l.get(0).fromEmailAddress());
		return l.get(0);
	}

	void none(String email, int before) throws Exception {
		Thread.sleep(500);
		var l = mailTo(email, before, 0);
		assertTrue(l.isEmpty(), l.stream().map(SecurityAlertsTest::subject).toList().toString());
	}

	@Test
	void securityChangesAreEmailedToThePerson() throws Exception {
		api = new TestApi(port);
		Institution abc = api.provision("abc", "office@abc.example");
		Caller office = api.signIn(abc.officeEmail(), abc.officePassword());
		api.call("PUT", "/api/office/mail-sender", office, "{\"address\":\"research@abc.example\"}");
		assertTrue(api.call("POST", "/api/office/mail-sender/check", office, null).body().contains("\"status\":\"verified\""));
		String email = "asha@abc.example";
		String[] created = api.createUser(office, "management", "Asha Rao", email, null, null);
		long id = Long.parseLong(created[0]);
		Browser laptop = new Browser(CHROME_MAC), phone = new Browser(SAFARI_IPHONE);

		// The account's first device: no alert (a new account, or the first sign-in after alerts were introduced).
		int n = SENT.size();
		Caller asha = signIn(laptop, email, created[1]);
		none(email, n);

		// Replacing the temporary password at first sign-in is expected: no alert.
		n = SENT.size();
		assertEquals(200, api.call("POST", "/api/account/password", asha, "{\"current\":\"" + created[1] + "\",\"next\":\"Copper-Lagoon-274\"}").statusCode());
		none(email, n);

		// The same browser again: no alert.
		n = SENT.size();
		asha = signIn(laptop, email, "Copper-Lagoon-274");
		none(email, n);

		// A browser the account has not used before: an alert with the device, the time and the address.
		n = SENT.size();
		signIn(phone, email, "Copper-Lagoon-274");
		var m = one(email, n, "New sign-in to your UniRise account");
		assertTrue(body(m).startsWith("Dear Asha Rao,") && body(m).contains("Device: Safari on iPhone/iPad") && body(m).contains(" IST")
			&& body(m).contains("Network address: ") && body(m).contains("https://site.example/#/account") && body(m).contains("Office of Research\nABC University"), body(m));
		// ... and only the first time.
		n = SENT.size();
		signIn(phone, email, "Copper-Lagoon-274");
		none(email, n);

		// The person changes their password: an alert, never containing the password.
		n = SENT.size();
		assertEquals(200, api.call("POST", "/api/account/password", asha, "{\"current\":\"Copper-Lagoon-274\",\"next\":\"Saffron-Ridge-618\"}").statusCode());
		m = one(email, n, "Your UniRise password was changed");
		assertFalse(body(m).contains("Saffron-Ridge-618") || body(m).contains("Copper-Lagoon-274"), body(m));

		// Two-step sign-in turned on, new recovery codes, turned off: an alert each.
		String secret = field(api.call("POST", "/api/account/2fa/setup", asha, null).body(), "secret");
		long step = TwoStepTest.now();
		n = SENT.size();
		var on = api.call("POST", "/api/account/2fa/enable", asha, "{\"code\":\"" + TwoStepTest.code(secret, step) + "\"}");
		assertEquals(200, on.statusCode(), on.body());
		m = one(email, n, "Two-step sign-in turned on for your UniRise account");
		assertFalse(body(m).contains(secret), "no secret in an email");
		n = SENT.size();
		var codes = api.call("POST", "/api/account/2fa/recovery-codes", asha, "{\"code\":\"" + TwoStepTest.code(secret, step + 1) + "\"}");
		assertEquals(200, codes.statusCode(), codes.body());
		m = one(email, n, "New recovery codes for your UniRise account");
		String recovery = codes.body().replaceAll("(?s).*\\[\"([^\"]+)\".*", "$1");
		assertFalse(body(m).contains(recovery), "no recovery code in an email");
		n = SENT.size();
		assertEquals(200, api.call("POST", "/api/account/2fa/disable", asha, "{\"code\":\"" + recovery + "\"}").statusCode());
		one(email, n, "Two-step sign-in turned off for your UniRise account");

		// The Office resets two-step sign-in, the UniRise team resets it, the Office resets the password: an alert each.
		n = SENT.size();
		assertEquals(200, api.call("POST", "/api/office/users/" + id + "/reset-2fa", office, null).statusCode());
		m = one(email, n, "Two-step sign-in was reset for your UniRise account");
		assertTrue(body(m).contains("The Office of Research reset two-step sign-in"), body(m));
		n = SENT.size();
		var team = TestApi.HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/platform/tenants/abc/reset-2fa")).header("X-Admin-Key", TestApi.OPERATOR)
			.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString("{\"email\":\"" + email + "\"}")).build(), HttpResponse.BodyHandlers.ofString());
		assertEquals(200, team.statusCode(), team.body());
		m = one(email, n, "Two-step sign-in was reset for your UniRise account");
		assertTrue(body(m).contains("The UniRise support team reset two-step sign-in"), body(m));
		n = SENT.size();
		var reset = api.call("POST", "/api/office/users/" + id + "/reset-password", office, null);
		assertEquals(200, reset.statusCode(), reset.body());
		m = one(email, n, "Your UniRise password was reset");
		assertFalse(body(m).contains(field(reset.body(), "temporaryPassword")), "the temporary password is not emailed with the alert");

		// A sample-data account is never emailed.
		TenantContext.run("abc", () -> tenant.sql("UPDATE app_user SET created_by = 'UniRise demo data' WHERE id = :u").param("u", id).update());
		n = SENT.size();
		signIn(new Browser(CHROME_MAC), email, resetPassword(office, id)); // a password reset, and a sign-in from a new device
		none(email, n);
	}

	/** A new temporary password for the account (the Office's reset), returned for signing in. */
	String resetPassword(Caller office, long id) throws Exception {
		var r = api.call("POST", "/api/office/users/" + id + "/reset-password", office, null);
		assertEquals(200, r.statusCode(), r.body());
		return field(r.body(), "temporaryPassword");
	}
}
