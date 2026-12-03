package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.tenancy.Provisioner;
import in.co.mentoredge.unirise.tenancy.TenantContext;
import in.co.mentoredge.unirise.tenancy.TenantDirectory;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

/**
 * University single sign-on (2026-12-01): faculty and staff sign in with their university's Google Workspace or
 * Microsoft 365 account instead of a UniRise password.
 * <p>
 * UniRise has one app at Google and one at Microsoft (client ids and secrets in the server's settings). Each institution's
 * Office of Research switches them on and pins them to its own Google domains (the token's verified email and hosted
 * domain must match) or its own Microsoft tenant (the token's tenant id must match), so no other organisation's accounts
 * are accepted, and a Microsoft account cannot claim an address it does not own. The person must already have a UniRise
 * account with that email: single sign-on never creates accounts. Everything after that is as for a password sign-in,
 * two-step sign-in included.
 * <ul>
 * <li>{@code GET /api/sso/providers}: which providers this server has.</li>
 * <li>{@code GET /api/sso/{google|microsoft}/start}: off to the provider, with state, nonce and PKCE.</li>
 * <li>{@code GET /api/sso/{google|microsoft}/callback}: back from it; signs in and returns to the website.</li>
 * <li>{@code GET|PUT /api/office/sso}: the institution's settings (the Office of Research, signed in).</li>
 * </ul>
 */
@RestController
@RequestMapping("/api")
public class SsoController {
	private static final Logger logger = LoggerFactory.getLogger(SsoController.class);
	static final String STATE_COOKIE = "unirise_sso";
	private static final String DOMAIN = "^(?=.{3,253}$)([a-z0-9-]{1,63}\\.)+[a-z]{2,24}$";
	private static final String TENANT = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

	private final JdbcClient control;
	private final TenantDirectory directory;
	private final AuthController auth;
	private final AccessService access;
	private final AdminLog log;
	private final Oidc.Provider google, microsoft;
	private final String apiUrl, siteUrl;
	private final List<String> googleIssuers, microsoftIssuers;
	private final boolean secureCookie;

	public SsoController(@Qualifier("controlJdbc") JdbcClient control, TenantDirectory directory, AuthController auth, AccessService access, AdminLog log,
		@Value("${app.sso.api-url:}") String apiUrl, @Value("${app.sso.site-url:${app.mail.site-url:}}") String siteUrl,
		@Value("${app.sso.google.client-id:}") String gId, @Value("${app.sso.google.client-secret:}") String gSecret,
		@Value("${app.sso.google.authorize-url:https://accounts.google.com/o/oauth2/v2/auth}") String gAuth,
		@Value("${app.sso.google.token-url:https://oauth2.googleapis.com/token}") String gToken,
		@Value("${app.sso.google.jwks-url:https://www.googleapis.com/oauth2/v3/certs}") String gKeys,
		@Value("${app.sso.google.issuers:https://accounts.google.com,accounts.google.com}") List<String> gIssuers,
		@Value("${app.sso.microsoft.client-id:}") String mId, @Value("${app.sso.microsoft.client-secret:}") String mSecret,
		@Value("${app.sso.microsoft.authorize-url:https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize}") String mAuth,
		@Value("${app.sso.microsoft.token-url:https://login.microsoftonline.com/organizations/oauth2/v2.0/token}") String mToken,
		@Value("${app.sso.microsoft.jwks-url:https://login.microsoftonline.com/common/discovery/v2.0/keys}") String mKeys,
		@Value("${app.sso.microsoft.issuer:https://login.microsoftonline.com/{tenantid}/v2.0}") String mIssuer,
		@Value("${app.session.secure-cookie:true}") boolean secureCookie) {
		this.control = control;
		this.directory = directory;
		this.auth = auth;
		this.access = access;
		this.log = log;
		this.apiUrl = apiUrl.replaceAll("/+$", "");
		this.siteUrl = siteUrl.replaceAll("/+$", "");
		this.google = new Oidc.Provider("google", gId, gSecret, gAuth, gToken, gKeys);
		this.microsoft = new Oidc.Provider("microsoft", mId, mSecret, mAuth, mToken, mKeys);
		this.googleIssuers = gIssuers;
		this.microsoftIssuers = List.of(mIssuer);
		this.secureCookie = secureCookie;
	}

	private Optional<Oidc.Provider> provider(String name) {
		Oidc.Provider p = "google".equals(name) ? google : "microsoft".equals(name) ? microsoft : null;
		return p != null && p.configured() && !apiUrl.isEmpty() && !siteUrl.isEmpty() ? Optional.of(p) : Optional.empty();
	}

	private String redirectUri(String provider) { return apiUrl + "/api/sso/" + provider + "/callback"; }

	@GetMapping("/sso/providers")
	Map<String, Object> providers() { return Json.of("google", provider("google").isPresent(), "microsoft", provider("microsoft").isPresent()); }

	/** Off to Google or Microsoft. The state is also kept in a cookie, so the answer can only finish a sign-in this browser began. */
	@GetMapping("/sso/{provider}/start")
	ResponseEntity<Void> start(@PathVariable String provider, @RequestParam(required = false) String email, HttpServletResponse res) {
		var p = provider(provider).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
		String state = Oidc.random(), nonce = Oidc.random(), verifier = Oidc.random();
		control.sql("DELETE FROM sso_state WHERE created_at < now() - interval '10 minutes'").update();
		control.sql("INSERT INTO sso_state(state_hash, provider, nonce, verifier) VALUES (:h, :p, :n, :v)")
			.param("h", Provisioner.hash(state)).param("p", provider).param("n", nonce).param("v", verifier).update();
		// Lax, not Strict: the cookie must come back with the provider's redirect, a top-level navigation from another site.
		res.addHeader("Set-Cookie", STATE_COOKIE + "=" + state + "; HttpOnly; SameSite=Lax; Path=/api/sso" + (secureCookie ? "; Secure" : "") + "; Max-Age=600");
		String hint = email != null && email.length() <= 200 && email.contains("@") ? email.trim() : null;
		return ResponseEntity.status(HttpStatus.FOUND).header(HttpHeaders.LOCATION, Oidc.authorizeUrl(p, redirectUri(provider), state, nonce, verifier, hint)).build();
	}

	private ResponseEntity<Void> toSite(String route) {
		return ResponseEntity.status(HttpStatus.FOUND).header(HttpHeaders.LOCATION, siteUrl + "/#" + route).header(HttpHeaders.CACHE_CONTROL, "no-store").build();
	}

	private ResponseEntity<Void> failed(String message) {
		return toSite("/login?sso_error=" + URLEncoder.encode(message, StandardCharsets.UTF_8));
	}

	@GetMapping("/sso/{provider}/callback")
	ResponseEntity<Void> callback(@PathVariable String provider, @RequestParam(required = false) String code, @RequestParam(required = false) String state,
		@RequestParam(required = false) String error, HttpServletRequest req, HttpServletResponse res) {
		var p = provider(provider).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
		res.addHeader("Set-Cookie", STATE_COOKIE + "=; HttpOnly; SameSite=Lax; Path=/api/sso" + (secureCookie ? "; Secure" : "") + "; Max-Age=0");
		String label = provider.equals("google") ? "Google" : "Microsoft";
		if (error != null) return failed("Sign-in with " + label + " was cancelled.");
		String cookie = null;
		if (req.getCookies() != null) for (var c : req.getCookies()) if (STATE_COOKIE.equals(c.getName())) cookie = c.getValue();
		if (code == null || state == null || cookie == null || !java.security.MessageDigest.isEqual(state.getBytes(StandardCharsets.UTF_8), cookie.getBytes(StandardCharsets.UTF_8)))
			return failed("That sign-in link has expired. Try again.");
		var saved = control.sql("DELETE FROM sso_state WHERE state_hash = :h AND provider = :p AND created_at > now() - interval '10 minutes' RETURNING nonce, verifier")
			.param("h", Provisioner.hash(state)).param("p", provider).query((r, n) -> new String[] { r.getString(1), r.getString(2) }).optional();
		if (saved.isEmpty()) return failed("That sign-in link has expired. Try again.");
		Map<String, Object> claims;
		try {
			String idToken = Oidc.exchange(p, code, redirectUri(provider), saved.get()[1]);
			claims = Oidc.verify(p, idToken, saved.get()[0], provider.equals("google") ? googleIssuers : microsoftIssuers, provider.equals("microsoft"));
		} catch (Exception e) {
			logger.warn("Single sign-on with {} failed: {}", label, e.getMessage());
			return failed("Sign-in with " + label + " did not work. Try again, or sign in with your password.");
		}
		// Who the provider says this is, then whether the institution allows that.
		String email;
		if (provider.equals("google")) {
			email = Json.str(claims.get("email"), 200).trim().toLowerCase(Locale.ROOT);
			if (!Boolean.TRUE.equals(claims.get("email_verified")) || email.isEmpty()) return failed("Google did not confirm an email address for this account.");
		} else {
			email = Json.str(claims.getOrDefault("email", claims.get("preferred_username")), 200).trim().toLowerCase(Locale.ROOT);
			if (!email.contains("@")) return failed("Microsoft did not give an email address for this account.");
		}
		// The provider's stable id picks the account. The email is used only to link an account that has no id yet, so a
		// reused university email cannot open someone else's account.
		Object id = provider.equals("microsoft") && claims.get("oid") != null ? claims.get("oid") : claims.get("sub");
		if (id == null) return failed("The sign-in did not say who you are. Try again, or sign in with your password.");
		String subject = String.valueOf(id);
		String column = provider.equals("google") ? "sso_google" : "sso_microsoft"; // fixed names, never from the request
		String linkedEmail = control.sql("SELECT email FROM account_login WHERE " + column + " = :s").param("s", subject).query(String.class).optional().orElse(null);
		var account = linkedEmail != null ? auth.account(linkedEmail) : auth.account(email);
		if (account.isEmpty()) return failed("There is no UniRise account for " + email + ". Ask your institution's Office of Research.");
		String taken = linkedEmail != null ? subject : control.sql("SELECT " + column + " FROM account_login WHERE institution_id = :i AND app_user_id = :u")
			.param("i", account.get().inst().id()).param("u", account.get().userId()).query(String.class).optional().orElse(null);
		if (taken != null && !taken.equals(subject)) return failed("That account is already linked to another " + label + " sign-in. Ask your Office of Research.");
		var settings = settings(account.get().inst().id());
		boolean allowed = provider.equals("google")
			? settings.googleOn() && settings.googleDomains().contains(email.substring(email.indexOf('@') + 1)) && settings.googleDomains().contains(Json.str(claims.get("hd")).toLowerCase(Locale.ROOT))
			: settings.microsoftOn() && settings.microsoftTenant() != null && settings.microsoftTenant().equals(Json.str(claims.get("tid")).toLowerCase(Locale.ROOT));
		if (!allowed) return failed("Your institution has not set up sign-in with " + label + " for this account. Sign in with your password.");
		if (account.get().user() == null) return failed("Your institution's access is suspended. Contact the UniRise team.");
		if (taken == null) control.sql("UPDATE account_login SET " + column + " = :s WHERE institution_id = :i AND app_user_id = :u AND " + column + " IS NULL")
			.param("s", subject).param("i", account.get().inst().id()).param("u", account.get().userId()).update();
		var result = auth.afterCredentials(account.get().inst(), account.get().user(), account.get().userId(), email, req, res);
		Object body = result.getBody();
		if (!result.getStatusCode().is2xxSuccessful()) return failed(body instanceof Map<?, ?> m && m.get("error") != null ? String.valueOf(m.get("error")) : "Sign-in did not work.");
		if (body instanceof Map<?, ?> m && m.get("twoStep") != null) // the authenticator code is still needed: the website asks for it
			return toSite("/login?twoStep=" + m.get("twoStep") + "&email=" + URLEncoder.encode(email, StandardCharsets.UTF_8));
		TenantContext.set(account.get().inst().slug());
		try { log.record(new Actor(account.get().userId(), null, false, String.valueOf(account.get().user().get("role")), String.valueOf(account.get().user().get("name"))), "Signed in with " + label, email, null); }
		finally { TenantContext.clear(); }
		return toSite("/");
	}

	// ---------- the institution's settings ----------

	record Settings(boolean googleOn, List<String> googleDomains, boolean microsoftOn, String microsoftTenant) {}

	Settings settings(long institutionId) {
		return control.sql("SELECT google_on, google_domains::text, microsoft_on, microsoft_tenant FROM institution_sso WHERE institution_id = :i").param("i", institutionId)
			.query((r, n) -> new Settings(r.getBoolean(1), Json.arr(Json.list(r.getString(2))).stream().map(String::valueOf).toList(), r.getBoolean(3), r.getString(4)))
			.optional().orElse(new Settings(false, List.of(), false, null));
	}

	private Actor office(HttpServletRequest req) {
		Actor a = access.actor(req);
		if (a.service() || !Actor.OFFICE.equals(a.role())) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only the Office of Research can do this.");
		return a;
	}

	private long institutionId() { return directory.bySlug(TenantContext.require()).orElseThrow().id(); }

	@GetMapping("/office/sso")
	Map<String, Object> get(HttpServletRequest req) {
		office(req);
		var s = settings(institutionId());
		return Json.of("available", providers(), "google", Json.of("on", s.googleOn(), "domains", s.googleDomains()), "microsoft", Json.of("on", s.microsoftOn(), "tenantId", s.microsoftTenant() == null ? "" : s.microsoftTenant()),
			"redirectUris", Json.of("google", apiUrl.isEmpty() ? "" : redirectUri("google"), "microsoft", apiUrl.isEmpty() ? "" : redirectUri("microsoft")));
	}

	public record ProviderIn(Boolean on, List<String> domains, String tenantId) {}
	public record SettingsIn(ProviderIn google, ProviderIn microsoft) {}

	@PutMapping("/office/sso")
	Map<String, Object> put(@RequestBody(required = false) SettingsIn b, HttpServletRequest req) {
		Actor a = office(req);
		boolean gOn = b != null && b.google() != null && Boolean.TRUE.equals(b.google().on());
		boolean mOn = b != null && b.microsoft() != null && Boolean.TRUE.equals(b.microsoft().on());
		List<String> domains = new ArrayList<>();
		for (String d : b == null || b.google() == null || b.google().domains() == null ? List.<String>of() : b.google().domains()) {
			String x = d == null ? "" : d.trim().toLowerCase(Locale.ROOT).replaceFirst("^@", "");
			if (x.isEmpty()) continue;
			if (!x.matches(DOMAIN)) throw RuleException.invalid("“" + d + "” is not a domain. Enter it like abc.edu.in.");
			if (!domains.contains(x) && domains.size() < 10) domains.add(x);
		}
		String tenant = b == null || b.microsoft() == null || b.microsoft().tenantId() == null ? "" : b.microsoft().tenantId().trim().toLowerCase(Locale.ROOT);
		if (gOn && domains.isEmpty()) throw RuleException.invalid("Enter your institution's Google Workspace domain.");
		if (!tenant.isEmpty() && !tenant.matches(TENANT)) throw RuleException.invalid("The Microsoft tenant ID looks like 1a2b3c4d-1234-5678-9abc-1234567890ab. Your IT team finds it in Microsoft Entra, under Overview.");
		if (mOn && tenant.isEmpty()) throw RuleException.invalid("Enter your institution's Microsoft tenant ID.");
		if (gOn && provider("google").isEmpty() || mOn && provider("microsoft").isEmpty()) throw RuleException.invalid("That provider is not available on this server yet.");
		long i = institutionId();
		control.sql("""
			INSERT INTO institution_sso(institution_id, google_on, google_domains, microsoft_on, microsoft_tenant) VALUES (:i, :g, CAST(:d AS jsonb), :m, :t)
			ON CONFLICT (institution_id) DO UPDATE SET google_on = :g, google_domains = CAST(:d AS jsonb), microsoft_on = :m, microsoft_tenant = :t, updated_at = now()""")
			.param("i", i).param("g", gOn).param("d", Json.write(domains)).param("m", mOn).param("t", tenant.isEmpty() ? null : tenant).update();
		log.record(a, "Single sign-on settings saved", null, (gOn ? "Google (" + String.join(", ", domains) + ")" : "Google off") + "; " + (mOn ? "Microsoft (tenant " + tenant + ")" : "Microsoft off"));
		return Map.of("ok", true);
	}
}
