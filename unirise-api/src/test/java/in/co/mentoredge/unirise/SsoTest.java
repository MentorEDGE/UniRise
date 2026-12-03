package in.co.mentoredge.unirise;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpServer;
import in.co.mentoredge.unirise.TestApi.Caller;
import in.co.mentoredge.unirise.TestApi.Institution;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * University single sign-on (2026-12-01) against a stand-in for Google and Microsoft: tokens signed with a test key,
 * served from a local token endpoint and key set. Two-step sign-in is required for management in this test.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false",
	"app.security.two-step-roles=management", "app.sso.api-url=http://api.example", "app.sso.site-url=https://site.example",
	"app.sso.google.client-id=gid", "app.sso.google.client-secret=gsecret", "app.sso.microsoft.client-id=mid", "app.sso.microsoft.client-secret=msecret" })
class SsoTest {
	static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:16");
	static final JsonMapper JSON = JsonMapper.builder().build();
	static final String TENANT = "1a2b3c4d-1234-5678-9abc-1234567890ab";
	static final Map<String, String> TOKENS = new ConcurrentHashMap<>();
	static final KeyPair KEY = keys(), OTHER = keys();
	static HttpServer idp;

	static KeyPair keys() {
		try { var g = KeyPairGenerator.getInstance("RSA"); g.initialize(2048); return g.generateKeyPair(); } catch (Exception e) { throw new IllegalStateException(e); }
	}

	@DynamicPropertySource
	static void props(DynamicPropertyRegistry r) throws Exception {
		PG.start();
		r.add("app.control.url", PG::getJdbcUrl);
		r.add("app.control.user", PG::getUsername);
		r.add("app.control.password", PG::getPassword);
		r.add("app.tenants.host", PG::getHost);
		r.add("app.tenants.port", () -> PG.getMappedPort(5432));
		idp = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		idp.createContext("/token", ex -> {
			String form = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
			Map<String, String> f = new LinkedHashMap<>();
			for (String kv : form.split("&")) { String[] x = kv.split("=", 2); f.put(URLDecoder.decode(x[0], StandardCharsets.UTF_8), URLDecoder.decode(x.length > 1 ? x[1] : "", StandardCharsets.UTF_8)); }
			String token = TOKENS.remove(f.get("code"));
			byte[] body = (token == null ? "{\"error\":\"invalid_grant\"}" : "{\"id_token\":\"" + token + "\"}").getBytes(StandardCharsets.UTF_8);
			boolean secretOk = f.get("client_secret") != null && f.get("code_verifier") != null && f.get("code_verifier").length() >= 43;
			ex.sendResponseHeaders(token != null && secretOk ? 200 : 400, body.length);
			ex.getResponseBody().write(body);
			ex.close();
		});
		idp.createContext("/jwks", ex -> {
			var pub = (RSAPublicKey) KEY.getPublic();
			var enc = Base64.getUrlEncoder().withoutPadding();
			byte[] body = ("{\"keys\":[{\"kty\":\"RSA\",\"kid\":\"k1\",\"alg\":\"RS256\",\"n\":\"" + enc.encodeToString(unsigned(pub.getModulus().toByteArray())) + "\",\"e\":\""
				+ enc.encodeToString(pub.getPublicExponent().toByteArray()) + "\"}]}").getBytes(StandardCharsets.UTF_8);
			ex.sendResponseHeaders(200, body.length);
			ex.getResponseBody().write(body);
			ex.close();
		});
		idp.start();
		String base = "http://127.0.0.1:" + idp.getAddress().getPort();
		for (String p : new String[] { "google", "microsoft" }) {
			r.add("app.sso." + p + ".authorize-url", () -> base + "/authorize");
			r.add("app.sso." + p + ".token-url", () -> base + "/token");
			r.add("app.sso." + p + ".jwks-url", () -> base + "/jwks");
		}
	}

	static byte[] unsigned(byte[] b) { return b.length > 1 && b[0] == 0 ? java.util.Arrays.copyOfRange(b, 1, b.length) : b; }

	@AfterAll
	static void stop() { if (idp != null) idp.stop(0); }

	@Value("${local.server.port}") int port;
	TestApi api;

	static String jwt(Map<String, Object> claims, KeyPair signer) throws Exception {
		var enc = Base64.getUrlEncoder().withoutPadding();
		String head = enc.encodeToString("{\"alg\":\"RS256\",\"kid\":\"k1\",\"typ\":\"JWT\"}".getBytes(StandardCharsets.UTF_8));
		String body = enc.encodeToString(JSON.writeValueAsBytes(claims));
		Signature s = Signature.getInstance("SHA256withRSA");
		s.initSign(signer.getPrivate());
		s.update((head + "." + body).getBytes(StandardCharsets.US_ASCII));
		return head + "." + body + "." + enc.encodeToString(s.sign());
	}

	/** A sign-in begun at UniRise: {state, nonce, state cookie}. */
	record Begun(String state, String nonce, String cookie, String location) {}

	Begun begin(String provider) throws Exception {
		var r = TestApi.HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/sso/" + provider + "/start?email=asha@abc.example")).GET().build(), HttpResponse.BodyHandlers.discarding());
		assertEquals(302, r.statusCode());
		String loc = r.headers().firstValue("Location").orElseThrow();
		String cookie = r.headers().allValues("Set-Cookie").stream().filter(h -> h.startsWith("unirise_sso=")).findFirst().orElseThrow();
		assertTrue(cookie.contains("SameSite=Lax") && cookie.contains("HttpOnly") && cookie.contains("Path=/api/sso"), cookie);
		return new Begun(param(loc, "state"), param(loc, "nonce"), cookie.substring(0, cookie.indexOf(';')), loc);
	}

	static String param(String url, String name) {
		var m = Pattern.compile("[?&]" + name + "=([^&]+)").matcher(url);
		assertTrue(m.find(), name + " in " + url);
		return URLDecoder.decode(m.group(1), StandardCharsets.UTF_8);
	}

	/** Back from the provider with a token holding these claims; the answer's Location and session cookie. */
	String[] back(String provider, Begun b, Map<String, Object> claims, KeyPair signer, boolean withCookie) throws Exception {
		String code = "code-" + Math.abs(new java.util.Random().nextLong());
		TOKENS.put(code, jwt(claims, signer));
		var req = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/sso/" + provider + "/callback?code=" + code + "&state=" + b.state())).GET();
		if (withCookie) req.header("Cookie", b.cookie());
		var r = TestApi.HTTP.send(req.build(), HttpResponse.BodyHandlers.discarding());
		assertEquals(302, r.statusCode());
		String sid = r.headers().allValues("Set-Cookie").stream().filter(h -> h.startsWith("unirise_sid=") && !h.startsWith("unirise_sid=;")).findFirst().map(h -> h.substring(0, h.indexOf(';'))).orElse(null);
		return new String[] { URLDecoder.decode(r.headers().firstValue("Location").orElseThrow(), StandardCharsets.UTF_8), sid };
	}

	@Test
	void aReusedEmailDoesNotOpenAnotherPersonsAccount() throws Exception {
		api = new TestApi(port);
		Institution s2 = api.provision("sso2", "office@sso2.example");
		Caller office = api.signIn(s2.officeEmail(), s2.officePassword());
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Physics\"}");
		api.faculty(office, "Asha Rao", "asha@sso2.example", "S2001", "Physics");
		assertEquals(200, api.call("PUT", "/api/office/sso", office, "{\"google\":{\"on\":true,\"domains\":[\"@sso2.example\"]}}").statusCode());
		// Asha signs in with her Google id: the account is linked to that id.
		var first = begin("google");
		Map<String, Object> asha = google(first, "asha@sso2.example");
		asha.put("hd", "sso2.example");
		assertEquals("https://site.example/#/", back("google", first, asha, KEY, true)[0]);
		// Someone else later gets the same university email, with a different Google id: refused, no session.
		var second = begin("google");
		Map<String, Object> other = google(second, "asha@sso2.example");
		other.put("hd", "sso2.example");
		other.put("sub", "someone-else");
		String[] refused = back("google", second, other, KEY, true);
		assertTrue(refused[0].contains("already linked to another Google sign-in") && refused[1] == null, refused[0]);
	}

	Map<String, Object> google(Begun b, String email) {
		long now = Instant.now().getEpochSecond();
		Map<String, Object> c = new LinkedHashMap<>(Map.of("iss", "https://accounts.google.com", "aud", "gid", "sub", "g-" + email, "email", email, "email_verified", true, "hd", "abc.example", "nonce", b.nonce(), "iat", now, "exp", now + 600));
		return c;
	}

	Map<String, Object> microsoft(Begun b, String email, String tid) {
		long now = Instant.now().getEpochSecond();
		return new LinkedHashMap<>(Map.of("iss", "https://login.microsoftonline.com/" + tid + "/v2.0", "aud", "mid", "tid", tid, "sub", "m-" + email, "preferred_username", email, "nonce", b.nonce(), "iat", now, "exp", now + 600));
	}

	@Test
	void universityAccountsSignIn() throws Exception {
		api = new TestApi(port);
		Institution abc = api.provision("abc", "office@abc.example");
		Caller office = api.signIn(abc.officeEmail(), abc.officePassword());
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Physics\"}");
		api.faculty(office, "Asha Rao", "asha@abc.example", "ABC001", "Physics");
		api.createUser(office, "management", "Dean Rao", "dean@abc.example", null, null);
		assertTrue(api.call("GET", "/api/sso/providers", Caller.NOBODY, null).body().contains("\"google\":true,\"microsoft\":true"));

		// Not set up yet: refused.
		var b = begin("google");
		assertTrue(b.location().startsWith("http://127.0.0.1:") && b.location().contains("code_challenge_method=S256") && b.location().contains("login_hint=asha%40abc.example")
			&& b.location().contains("redirect_uri=http%3A%2F%2Fapi.example%2Fapi%2Fsso%2Fgoogle%2Fcallback"), b.location());
		assertTrue(back("google", b, google(b, "asha@abc.example"), KEY, true)[0].contains("has not set up sign-in with Google"));

		// The Office sets it up: Google for abc.example, Microsoft for its tenant.
		assertEquals(400, api.call("PUT", "/api/office/sso", office, "{\"google\":{\"on\":true,\"domains\":[\"not a domain\"]}}").statusCode());
		assertEquals(400, api.call("PUT", "/api/office/sso", office, "{\"microsoft\":{\"on\":true,\"tenantId\":\"\"}}").statusCode());
		assertEquals(200, api.call("PUT", "/api/office/sso", office, "{\"google\":{\"on\":true,\"domains\":[\"@ABC.example\"]},\"microsoft\":{\"on\":true,\"tenantId\":\"" + TENANT.toUpperCase() + "\"}}").statusCode());
		assertTrue(api.call("GET", "/api/office/sso", office, null).body().contains("\"domains\":[\"abc.example\"]"));

		// Google: signs in and returns to the website with a session.
		b = begin("google");
		String[] ok = back("google", b, google(b, "asha@abc.example"), KEY, true);
		assertEquals("https://site.example/#/", ok[0]);
		assertTrue(api.call("GET", "/api/session", new Caller(null, ok[1]), null).body().contains("asha@abc.example"));
		assertTrue(api.call("GET", "/api/office/audit", office, null).body().contains("Signed in with Google"));

		// Refused: replayed state, no state cookie, another key's signature, wrong audience, wrong nonce, unverified email,
		// a personal Google account (no hosted domain), and someone with no UniRise account.
		assertTrue(back("google", b, google(b, "asha@abc.example"), KEY, true)[0].contains("expired"), "a state works once");
		var b2 = begin("google");
		assertTrue(back("google", b2, google(b2, "asha@abc.example"), KEY, false)[0].contains("expired"), "the answer must come back to the browser that began");
		String[] bad = { "signature", "aud", "nonce", "verified", "hd", "stranger" };
		for (String what : bad) {
			var bb = begin("google");
			var c = google(bb, what.equals("stranger") ? "stranger@abc.example" : "asha@abc.example");
			KeyPair signer = KEY;
			switch (what) {
				case "signature" -> signer = OTHER;
				case "aud" -> c.put("aud", "someone-else");
				case "nonce" -> c.put("nonce", "replayed");
				case "verified" -> c.put("email_verified", false);
				case "hd" -> c.remove("hd");
				default -> {}
			}
			String[] r = back("google", bb, c, signer, true);
			assertTrue(r[0].contains("sso_error=") && r[1] == null, what + ": " + r[0]);
			if (what.equals("stranger")) assertTrue(r[0].contains("no UniRise account for stranger@abc.example"), r[0]);
		}

		// Microsoft: the institution's own tenant only.
		var m = begin("microsoft");
		ok = back("microsoft", m, microsoft(m, "asha@abc.example", TENANT), KEY, true);
		assertEquals("https://site.example/#/", ok[0]);
		var m2 = begin("microsoft");
		assertTrue(back("microsoft", m2, microsoft(m2, "asha@abc.example", "99999999-1234-5678-9abc-1234567890ab"), KEY, true)[0].contains("has not set up sign-in with Microsoft"),
			"another organisation's tenant is refused");

		// Two-step sign-in still applies: management is sent to set it up, with no session yet.
		var d = begin("google");
		String[] dean = back("google", d, google(d, "dean@abc.example"), KEY, true);
		assertTrue(dean[0].startsWith("https://site.example/#/login?twoStep=setup&email=dean@abc.example") && dean[1] == null, dean[0]);

		// Former faculty cannot sign in this way either.
		@SuppressWarnings("unchecked") Map<String, Object> f = (Map<String, Object>) JSON.readValue(api.call("GET", "/api/data", office, null).body(), Map.class);
		@SuppressWarnings("unchecked") Map<String, Object> asha = ((java.util.List<Map<String, Object>>) f.get("faculty")).stream().filter(x -> "ABC001".equals(x.get("id"))).findFirst().orElseThrow();
		asha.put("active", false); asha.put("exitReason", "Retired"); asha.put("exitDate", java.time.LocalDate.now().toString());
		assertEquals(200, api.call("PUT", "/api/faculty/ABC001", office, JSON.writeValueAsString(asha)).statusCode());
		var g = begin("google");
		assertTrue(back("google", g, google(g, "asha@abc.example"), KEY, true)[0].contains("faculty profile is inactive"));
	}
}
