package in.co.mentoredge.unirise.api;

import java.math.BigInteger;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.RSAPublicKeySpec;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

/**
 * The OpenID Connect pieces for university single sign-on (2026-12-01): the sign-in address at Google or Microsoft (with
 * state, nonce and PKCE), exchanging the code for an ID token, and checking that token: RS256 signature against the
 * provider's published keys, issuer, audience, expiry and nonce. No library: the JDK's RSA verifies the signature.
 */
final class Oidc {
	/** A provider as configured: its app's client id and secret, and its endpoints. */
	record Provider(String name, String clientId, String clientSecret, String authorizeUrl, String tokenUrl, String jwksUrl) {
		boolean configured() { return !clientId.isBlank() && !clientSecret.isBlank(); }
	}

	private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build();
	private static final Base64.Decoder B64URL = Base64.getUrlDecoder();
	/** Published keys by JWKS address, with when they were fetched. */
	private static final Map<String, Map.Entry<Instant, Map<String, PublicKey>>> KEYS = new ConcurrentHashMap<>();

	private Oidc() {}

	static String random() {
		byte[] b = new byte[32];
		new java.security.SecureRandom().nextBytes(b);
		return Base64.getUrlEncoder().withoutPadding().encodeToString(b);
	}

	/** PKCE S256 challenge for a verifier. */
	static String challenge(String verifier) {
		try {
			return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)));
		} catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	private static String form(Map<String, String> m) {
		return m.entrySet().stream().map(e -> URLEncoder.encode(e.getKey(), StandardCharsets.UTF_8) + "=" + URLEncoder.encode(e.getValue(), StandardCharsets.UTF_8)).collect(Collectors.joining("&"));
	}

	static String authorizeUrl(Provider p, String redirectUri, String state, String nonce, String verifier, String loginHint) {
		var q = new java.util.LinkedHashMap<String, String>();
		q.put("client_id", p.clientId());
		q.put("response_type", "code");
		q.put("redirect_uri", redirectUri);
		q.put("scope", "openid email profile");
		q.put("state", state);
		q.put("nonce", nonce);
		q.put("code_challenge", challenge(verifier));
		q.put("code_challenge_method", "S256");
		q.put("prompt", "select_account");
		if (loginHint != null && !loginHint.isBlank()) q.put("login_hint", loginHint);
		return p.authorizeUrl() + (p.authorizeUrl().contains("?") ? "&" : "?") + form(q);
	}

	/** The ID token for a code, from the provider's token endpoint. */
	static String exchange(Provider p, String code, String redirectUri, String verifier) throws Exception {
		var res = HTTP.send(HttpRequest.newBuilder(URI.create(p.tokenUrl())).timeout(Duration.ofSeconds(10)).header("Content-Type", "application/x-www-form-urlencoded")
			.POST(HttpRequest.BodyPublishers.ofString(form(Map.of("grant_type", "authorization_code", "code", code, "redirect_uri", redirectUri,
				"client_id", p.clientId(), "client_secret", p.clientSecret(), "code_verifier", verifier)))).build(), HttpResponse.BodyHandlers.ofString());
		if (res.statusCode() != 200) throw new SecurityException("token endpoint answered " + res.statusCode());
		Object token = Json.map(res.body()).get("id_token");
		if (!(token instanceof String t) || t.isBlank()) throw new SecurityException("no ID token");
		return t;
	}

	/** The verified claims of an ID token; throws SecurityException when anything is wrong. */
	static Map<String, Object> verify(Provider p, String jwt, String expectedNonce, List<String> issuers, boolean issuerFromTenant) throws Exception {
		String[] parts = jwt.split("\\.");
		if (parts.length != 3) throw new SecurityException("not a JWT");
		Map<String, Object> header = Json.map(new String(B64URL.decode(parts[0]), StandardCharsets.UTF_8));
		if (!"RS256".equals(header.get("alg"))) throw new SecurityException("unexpected algorithm");
		PublicKey key = key(p.jwksUrl(), String.valueOf(header.get("kid")));
		Signature sig = Signature.getInstance("SHA256withRSA");
		sig.initVerify(key);
		sig.update((parts[0] + "." + parts[1]).getBytes(StandardCharsets.US_ASCII));
		if (!sig.verify(B64URL.decode(parts[2]))) throw new SecurityException("bad signature");
		Map<String, Object> c = Json.map(new String(B64URL.decode(parts[1]), StandardCharsets.UTF_8));
		long now = Instant.now().getEpochSecond();
		Object aud = c.get("aud");
		boolean audOk = aud instanceof String s ? s.equals(p.clientId()) : aud instanceof List<?> l && l.contains(p.clientId());
		if (!audOk) throw new SecurityException("wrong audience");
		if (Json.num(c.get("exp")).longValue() < now - 60) throw new SecurityException("expired");
		if (c.get("iat") != null && Json.num(c.get("iat")).longValue() > now + 300) throw new SecurityException("issued in the future");
		if (!expectedNonce.equals(c.get("nonce"))) throw new SecurityException("wrong nonce");
		String iss = String.valueOf(c.get("iss"));
		boolean issOk = issuerFromTenant ? issuers.stream().anyMatch(t -> t.replace("{tenantid}", String.valueOf(c.get("tid"))).equals(iss)) : issuers.contains(iss);
		if (!issOk) throw new SecurityException("wrong issuer");
		return c;
	}

	/** The provider's signing key with this id; the published keys are re-read hourly, or at most every 5 minutes for an unknown id. */
	private static PublicKey key(String jwksUrl, String kid) throws Exception {
		var cached = KEYS.get(jwksUrl);
		boolean stale = cached == null || cached.getKey().isBefore(Instant.now().minus(Duration.ofHours(1)));
		boolean unknown = cached != null && !cached.getValue().containsKey(kid) && cached.getKey().isBefore(Instant.now().minus(Duration.ofMinutes(5)));
		if (stale || unknown) {
			var res = HTTP.send(HttpRequest.newBuilder(URI.create(jwksUrl)).timeout(Duration.ofSeconds(10)).GET().build(), HttpResponse.BodyHandlers.ofString());
			if (res.statusCode() != 200) throw new SecurityException("keys unavailable");
			Map<String, PublicKey> keys = new ConcurrentHashMap<>();
			for (Object o : Json.arr(Json.map(res.body()).get("keys"))) {
				Map<String, Object> k = Json.obj(o);
				if (!"RSA".equals(k.get("kty")) || k.get("kid") == null) continue;
				var spec = new RSAPublicKeySpec(new BigInteger(1, B64URL.decode((String) k.get("n"))), new BigInteger(1, B64URL.decode((String) k.get("e"))));
				keys.put((String) k.get("kid"), KeyFactory.getInstance("RSA").generatePublic(spec));
			}
			cached = Map.entry(Instant.now(), keys);
			KEYS.put(jwksUrl, cached);
		}
		PublicKey key = cached.getValue().get(kid);
		if (key == null) throw new SecurityException("unknown signing key");
		return key;
	}
}
