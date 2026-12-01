package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.tenancy.AppProperties;
import in.co.mentoredge.unirise.tenancy.Provisioner;
import in.co.mentoredge.unirise.tenancy.TenantContext;
import in.co.mentoredge.unirise.tenancy.TenantDirectory;
import jakarta.annotation.PreDestroy;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Security alert emails (2026-12-01): the person is told when their account is signed in on a new device, when its
 * password is changed or reset, and when two-step sign-in is turned on, turned off or reset, or new recovery codes are
 * made. So someone who takes over an account cannot do it quietly. Sent like every other email to the institution's
 * people: from its own verified Office of Research address ({@link InstitutionSender}), in the background, a failure
 * logged and never undoing the action. Replies go to the Office. Never contains a password or a code. Sample-data
 * accounts ('UniRise demo data') are never emailed.
 * <p>
 * A device is a browser, known by a random id in a long-lived cookie ({@link #DEVICE_COOKIE}); only its hash is stored
 * ({@code known_device}). An account's first recorded device is not alerted, so nobody is emailed for the first sign-in
 * after this was introduced, or for a new account's first sign-in.
 */
@Component
public class SecurityMail {
	private static final Logger log = LoggerFactory.getLogger(SecurityMail.class);
	static final String DEVICE_COOKIE = "unirise_device";
	static final int DEVICE_COOKIE_SECONDS = 400 * 24 * 3600; // the longest browsers keep a cookie
	private static final DateTimeFormatter WHEN = DateTimeFormatter.ofPattern("d MMM yyyy, h:mm a", Locale.ENGLISH);
	private static final ZoneId IST = ZoneId.of("Asia/Kolkata");

	public enum Alert { NEW_DEVICE, PASSWORD_CHANGED, PASSWORD_RESET, TWO_STEP_ON, TWO_STEP_OFF, TWO_STEP_RESET_BY_OFFICE, TWO_STEP_RESET_BY_TEAM, RECOVERY_CODES }

	private final JdbcClient tenant, control;
	private final TenantDirectory directory;
	private final InstitutionSender sender;
	private final AppProperties.Mail mail;
	private final ExecutorService background = Executors.newVirtualThreadPerTaskExecutor();

	public SecurityMail(@Qualifier("tenantJdbc") JdbcClient tenant, @Qualifier("controlJdbc") JdbcClient control, TenantDirectory directory, InstitutionSender sender, AppProperties props) {
		this.tenant = tenant;
		this.control = control;
		this.directory = directory;
		this.sender = sender;
		this.mail = props.mail();
	}

	@PreDestroy
	void stop() { background.shutdown(); }

	/** A usable device id from the cookie, or null (missing or malformed). */
	static String deviceId(String cookieValue) {
		return cookieValue != null && cookieValue.matches("[0-9a-f]{32,128}") ? cookieValue : null;
	}

	/**
	 * Records a completed sign-in from this browser; emails the person when the account has signed in before, but never
	 * from this browser. Old devices (not seen for 400 days) are forgotten.
	 */
	public void signedIn(long institutionId, long userId, String deviceId, String userAgent, String ip) {
		String h = Provisioner.hash(deviceId);
		String ua = userAgent == null ? null : userAgent.substring(0, Math.min(300, userAgent.length()));
		int seen = control.sql("UPDATE known_device SET last_seen_at = now(), user_agent = :ua WHERE institution_id = :i AND app_user_id = :u AND device_hash = :h")
			.param("ua", ua).param("i", institutionId).param("u", userId).param("h", h).update();
		if (seen > 0) return;
		boolean hadOthers = control.sql("SELECT EXISTS (SELECT 1 FROM known_device WHERE institution_id = :i AND app_user_id = :u AND last_seen_at > now() - interval '400 days')")
			.param("i", institutionId).param("u", userId).query(Boolean.class).single();
		control.sql("INSERT INTO known_device(institution_id, app_user_id, device_hash, user_agent) VALUES (:i, :u, :h, :ua) ON CONFLICT DO NOTHING")
			.param("i", institutionId).param("u", userId).param("h", h).param("ua", ua).update();
		control.sql("DELETE FROM known_device WHERE institution_id = :i AND app_user_id = :u AND last_seen_at < now() - interval '400 days'")
			.param("i", institutionId).param("u", userId).update();
		if (hadOthers) send(institutionId, userId, Alert.NEW_DEVICE, describe(ua), ip);
	}

	/** Emails the person about a change to their account's security. */
	public void alert(long institutionId, long userId, Alert alert) { send(institutionId, userId, alert, null, null); }

	private record Person(String email, String name, String createdBy) {}

	private void send(long institutionId, long userId, Alert alert, String browser, String ip) {
		if (!sender.available()) return;
		var inst = directory.byId(institutionId);
		if (inst.isEmpty()) return;
		String email = control.sql("SELECT email FROM account_login WHERE institution_id = :i AND app_user_id = :u").param("i", institutionId).param("u", userId)
			.query(String.class).optional().orElse(null);
		if (email == null) return;
		// The name and whether it is a sample account are in the institution's own database.
		String previous = TenantContext.current();
		TenantContext.set(inst.get().slug());
		Person p;
		try {
			p = tenant.sql("SELECT name, coalesce(created_by, '') FROM app_user WHERE id = :u").param("u", userId)
				.query((r, n) -> new Person(email, r.getString(1), r.getString(2))).optional().orElse(null);
		} finally {
			if (previous == null) TenantContext.clear(); else TenantContext.set(previous);
		}
		if (p == null || DecisionMail.DEMO.equals(p.createdBy())) return;
		String institution = directory.name(institutionId);
		String[] mailText = text(alert, p, browser, ip);
		background.submit(() -> {
			try {
				if (sender.send(institutionId, institution, p.email(), mailText[0], mailText[1])) log.info("Security alert ({}) sent to an account of institution {}", alert, institutionId);
			} catch (RuntimeException e) {
				log.warn("Security alert ({}) could not be sent: {}", alert, e.getMessage());
			}
		});
	}

	/** {subject, body}. */
	private String[] text(Alert alert, Person p, String browser, String ip) {
		String site = mail.siteUrl().replaceAll("/+$", "");
		String when = ZonedDateTime.now(IST).format(WHEN) + " IST";
		String account = "your UniRise account (" + p.email() + ")";
		String dear = "Dear " + InstitutionSender.oneLine(p.name()) + ",\n\n";
		String notYou = "If this was you, you don't need to do anything.\n\n"
			+ "If it wasn't you, change your password straight away at " + site + "/#/account, sign out any device you don't recognise under "
			+ "Signed-in devices on the same page, and reply to this email to tell the Office of Research.\n\n";
		String notAsked = "If you didn't ask for this, reply to this email straight away.\n\n";
		return switch (alert) {
			case NEW_DEVICE -> new String[] { "New sign-in to your UniRise account", dear
				+ "We noticed a sign-in to " + account + " from a device it hasn't used before:\n\n"
				+ "  Device: " + browser + "\n  Time: " + when + "\n" + (ip == null ? "" : "  Network address: " + ip + "\n") + "\n" + notYou };
			case PASSWORD_CHANGED -> new String[] { "Your UniRise password was changed", dear
				+ "The password of " + account + " was changed on " + when + ". Every other device signed in to the account was signed out.\n\n"
				+ "If this was you, you don't need to do anything.\n\n"
				+ "If it wasn't you, reply to this email straight away so the Office of Research can give you a new password.\n\n" };
			case PASSWORD_RESET -> new String[] { "Your UniRise password was reset", dear
				+ "The Office of Research gave " + account + " a temporary password on " + when + ", and every device signed in to it was signed out. "
				+ "You will choose a new password the next time you sign in.\n\n" + notAsked };
			case TWO_STEP_ON -> new String[] { "Two-step sign-in turned on for your UniRise account", dear
				+ "Two-step sign-in was turned on for " + account + " on " + when + ". Signing in now needs your password and a code from your authenticator app. "
				+ "Keep your recovery codes somewhere safe.\n\n" + "If this was you, you don't need to do anything.\n\n"
				+ "If it wasn't you, reply to this email straight away: someone may know your password.\n\n" };
			case TWO_STEP_OFF -> new String[] { "Two-step sign-in turned off for your UniRise account", dear
				+ "Two-step sign-in was turned off for " + account + " on " + when + ". Signing in now needs only your password.\n\n"
				+ "If this was you, you don't need to do anything.\n\n"
				+ "If it wasn't you, change your password straight away at " + site + "/#/account, turn two-step sign-in back on there, "
				+ "and reply to this email to tell the Office of Research.\n\n" };
			case TWO_STEP_RESET_BY_OFFICE, TWO_STEP_RESET_BY_TEAM -> new String[] { "Two-step sign-in was reset for your UniRise account", dear
				+ (alert == Alert.TWO_STEP_RESET_BY_OFFICE ? "The Office of Research" : "The UniRise support team") + " reset two-step sign-in for " + account
				+ " on " + when + ", and every device signed in to it was signed out. The next time you sign in, you will set it up again with your authenticator app.\n\n" + notAsked };
			case RECOVERY_CODES -> new String[] { "New recovery codes for your UniRise account", dear
				+ "New recovery codes were made for " + account + " on " + when + ". The old codes no longer work.\n\n" + notYou };
		};
	}

	/** A browser's name in plain words, from its user-agent text (as the Account page shows it). */
	static String describe(String ua) {
		if (ua == null || ua.isBlank()) return "Unknown browser";
		String browser = ua.contains("Edg/") ? "Edge" : ua.contains("Chrome/") ? "Chrome" : ua.contains("Firefox/") ? "Firefox" : ua.contains("Safari/") ? "Safari" : "Browser";
		String os = ua.matches(".*(iPhone|iPad).*") ? "iPhone/iPad" : ua.contains("Android") ? "Android" : ua.contains("Mac OS X") ? "Mac"
			: ua.contains("Windows") ? "Windows" : ua.contains("Linux") ? "Linux" : "";
		return os.isEmpty() ? browser : browser + " on " + os;
	}
}
