package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.tenancy.Provisioner;
import in.co.mentoredge.unirise.tenancy.TenantContext;
import in.co.mentoredge.unirise.tenancy.TenantDirectory;
import jakarta.annotation.PreDestroy;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Webhooks (2026-12-01): UniRise tells an institution's own system (HR, ERP, a research portal) when an entry or a profile
 * update is submitted or decided. One address per institution, set by the Office of Research, with the events it wants.
 * <p>
 * Each delivery is a JSON POST signed with the institution's secret: header {@code X-UniRise-Signature: sha256=<hex>} is the
 * HMAC-SHA256 of {@code <X-UniRise-Timestamp>.<body>}. A delivery that fails (no answer in 10 seconds, or not a 2xx) is
 * tried again after 1 and 5 minutes. Every attempt is logged for the Office (the newest 200 are kept). Never blocks or
 * undoes the action that caused it.
 * <p>
 * Only https addresses on the public internet are accepted: an address that resolves to a private, loopback, link-local
 * or cloud metadata network is refused when it is saved and again before every delivery, so a webhook cannot reach
 * UniRise's own network.
 */
@Component
public class Webhooks {
	private static final Logger log = LoggerFactory.getLogger(Webhooks.class);
	public static final List<String> EVENTS = List.of("record.submitted", "record.approved", "record.changes_requested", "record.rejected",
		"profile.submitted", "profile.approved", "profile.changes_requested", "profile.rejected");
	static final long[] RETRY_SECONDS = { 60, 300 };

	private final JdbcClient control;
	private final TenantDirectory directory;
	private final boolean allowPrivate;
	private final long retryScale;
	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build();
	private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(1, Thread.ofVirtual().factory());

	public Webhooks(@Qualifier("controlJdbc") JdbcClient control, TenantDirectory directory,
		@Value("${app.webhooks.allow-private-hosts:false}") boolean allowPrivate, @Value("${app.webhooks.retry-scale-ms:1000}") long retryScale) {
		this.control = control;
		this.directory = directory;
		this.allowPrivate = allowPrivate; // tests only: deliveries to a receiver on this machine
		this.retryScale = retryScale;     // tests shorten the retry waits
	}

	@PreDestroy
	void stop() { scheduler.shutdownNow(); }

	public record Hook(String url, String secret, List<String> events, boolean enabled) {}

	public Optional<Hook> hook(long institutionId) {
		return control.sql("SELECT url, secret, events::text, enabled FROM institution_webhook WHERE institution_id = :i").param("i", institutionId)
			.query((r, n) -> new Hook(r.getString(1), r.getString(2), Json.arr(Json.list(r.getString(3))).stream().map(String::valueOf).toList(), r.getBoolean(4))).optional();
	}

	/** The address is acceptable: https (http only in tests) and on the public internet. Null when fine, else why not. */
	String problem(String url) {
		URI u;
		try { u = URI.create(url == null ? "" : url.trim()); } catch (IllegalArgumentException e) { return "Enter a full web address, starting with https://"; }
		if (u.getHost() == null || !"https".equals(u.getScheme()) && !(allowPrivate && "http".equals(u.getScheme()))) return "Enter a full web address, starting with https://";
		if (u.getUserInfo() != null) return "The address must not contain a user name or password.";
		if (url.length() > 500) return "The address is too long.";
		if (allowPrivate) return null;
		try {
			for (InetAddress a : InetAddress.getAllByName(u.getHost())) if (privateAddress(a)) return "That address is on a private network. Use an address your system receives on the internet.";
		} catch (UnknownHostException e) {
			return "That address could not be found. Check the web address.";
		}
		return null;
	}

	static boolean privateAddress(InetAddress a) {
		if (a.isAnyLocalAddress() || a.isLoopbackAddress() || a.isLinkLocalAddress() || a.isSiteLocalAddress() || a.isMulticastAddress()) return true;
		byte[] b = a.getAddress();
		if (b.length == 4) return privateV4(b);
		// IPv4 carried inside an IPv6 address: mapped (::ffff:a.b.c.d), compatible (::a.b.c.d), NAT64 (64:ff9b::/96) and 6to4 (2002::/16).
		if (allZero(b, 0, 10) && b[10] == -1 && b[11] == -1 || allZero(b, 0, 12)) return privateV4(Arrays.copyOfRange(b, 12, 16));
		if (b[0] == 0x00 && b[1] == 0x64 && b[2] == (byte) 0xff && b[3] == (byte) 0x9b && allZero(b, 4, 12)) return privateV4(Arrays.copyOfRange(b, 12, 16));
		if (b[0] == 0x20 && b[1] == 0x02) return privateV4(Arrays.copyOfRange(b, 2, 6));
		if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0 && b[3] == 0) return true; // Teredo: its address is obscured, so refuse it
		return (b[0] & 0xfe) == 0xfc; // IPv6 unique local (fc00::/7)
	}

	private static boolean privateV4(byte[] b) {
		int x = b[0] & 0xff, y = b[1] & 0xff;
		return x == 0 || x == 10 || x == 127 || x == 169 && y == 254 || x == 172 && y >= 16 && y <= 31 || x == 192 && y == 168
			|| x == 100 && y >= 64 && y <= 127 /* carrier-grade NAT */ || x == 192 && y == 0 && (b[2] & 0xff) == 0 || x == 198 && (y == 18 || y == 19) || x >= 224;
	}

	private static boolean allZero(byte[] b, int from, int to) {
		for (int i = from; i < to; i++) if (b[i] != 0) return false;
		return true;
	}

	/** Announces an event of the current institution (called inside its request); returns at once. */
	public void fire(String event, Map<String, Object> data) {
		String slug = TenantContext.current();
		if (slug == null) return;
		var inst = directory.bySlug(slug);
		if (inst.isEmpty()) return;
		long id = inst.get().id();
		var hook = hook(id);
		if (hook.isEmpty() || !hook.get().enabled() || !hook.get().events().contains(event)) return;
		String deliveryId = "dlv_" + Provisioner.randomHex(12);
		String body = Json.write(Json.of("id", deliveryId, "event", event, "occurredAt", Instant.now().toString(), "institution", slug, "data", data));
		scheduler.execute(() -> attempt(id, hook.get(), deliveryId, event, body, 1));
	}

	/** A test delivery ("ping"), sent now; the result for the Office. */
	public Map<String, Object> ping(long institutionId, String slug) {
		var hook = hook(institutionId).orElseThrow(() -> RuleException.invalid("Set a webhook address first."));
		String deliveryId = "dlv_" + Provisioner.randomHex(12);
		String body = Json.write(Json.of("id", deliveryId, "event", "ping", "occurredAt", Instant.now().toString(), "institution", slug, "data", Json.of("message", "Test delivery from UniRise")));
		Integer code = send(institutionId, hook, deliveryId, "ping", body, 1);
		return Json.of("delivered", code != null && code >= 200 && code < 300, "statusCode", code);
	}

	private void attempt(long institutionId, Hook hook, String deliveryId, String event, String body, int attempt) {
		Integer code = send(institutionId, hook, deliveryId, event, body, attempt);
		if ((code == null || code < 200 || code >= 300) && attempt <= RETRY_SECONDS.length) {
			scheduler.schedule(() -> attempt(institutionId, hook(institutionId).orElse(hook), deliveryId, event, body, attempt + 1), RETRY_SECONDS[attempt - 1] * retryScale, TimeUnit.MILLISECONDS);
		}
	}

	/** One POST; logs it. The status code, or null when there was no answer. */
	private Integer send(long institutionId, Hook hook, String deliveryId, String event, String body, int attempt) {
		Integer code = null;
		String error = null;
		try {
			String why = problem(hook.url());
			if (why != null) throw new IllegalStateException(why);
			String ts = String.valueOf(Instant.now().getEpochSecond());
			var res = http.send(HttpRequest.newBuilder(URI.create(hook.url().trim())).timeout(Duration.ofSeconds(10))
				.header("Content-Type", "application/json").header("User-Agent", "UniRise-Webhooks/1.0")
				.header("X-UniRise-Event", event).header("X-UniRise-Delivery", deliveryId).header("X-UniRise-Timestamp", ts)
				.header("X-UniRise-Signature", "sha256=" + sign(hook.secret(), ts + "." + body))
				.POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8)).build(), HttpResponse.BodyHandlers.discarding());
			code = res.statusCode();
			if (code < 200 || code >= 300) error = "Answered " + code;
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			error = "Interrupted";
		} catch (Exception e) {
			error = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
		}
		try {
			control.sql("INSERT INTO webhook_delivery(institution_id, delivery_id, event, attempt, status_code, error) VALUES (:i, :d, :e, :a, :c, :err)")
				.param("i", institutionId).param("d", deliveryId).param("e", event).param("a", attempt).param("c", code).param("err", error == null ? null : error.substring(0, Math.min(300, error.length()))).update();
			control.sql("DELETE FROM webhook_delivery WHERE institution_id = :i AND id < (SELECT min(id) FROM (SELECT id FROM webhook_delivery WHERE institution_id = :i ORDER BY id DESC LIMIT 200) k)")
				.param("i", institutionId).update();
		} catch (RuntimeException e) {
			log.warn("Webhook delivery log failed: {}", e.getMessage());
		}
		if (error != null) log.info("Webhook {} ({}) to institution {} attempt {}: {}", deliveryId, event, institutionId, attempt, error);
		return code;
	}

	/** Hex HMAC-SHA256: what a receiver computes to check a delivery came from UniRise. */
	static String sign(String secret, String text) {
		try {
			Mac mac = Mac.getInstance("HmacSHA256");
			mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
			return HexFormat.of().formatHex(mac.doFinal(text.getBytes(StandardCharsets.UTF_8)));
		} catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}
}
