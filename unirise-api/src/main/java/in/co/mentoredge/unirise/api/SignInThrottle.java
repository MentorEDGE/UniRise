package in.co.mentoredge.unirise.api;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Failed sign-ins: 5 per email or 100 per client address within 15 minutes lock that key for the rest of the window.
 * Kept in the control-plane database so restarts and multiple tasks share the count.
 */
@Service
public class SignInThrottle {
	static final int PER_EMAIL = 5, PER_ADDRESS = 100, WINDOW_MINUTES = 15; // 100 per address: a campus of mistypes never locks it out
	private final JdbcClient control;

	public SignInThrottle(@Qualifier("controlJdbc") JdbcClient control) { this.control = control; }

	/**
	 * Counts this attempt before its password is checked, in one statement, so concurrent attempts cannot all pass
	 * the check at once. True while the attempt is within the limit. Callers keep the count for a failed attempt and
	 * use {@link #clear} or {@link #refund} after a success.
	 */
	public boolean admit(String key, int limit) { return admit(key, limit, WINDOW_MINUTES); }

	/** The same, with its own window (the public enquiry form uses an hour). */
	public boolean admit(String key, int limit, int windowMinutes) {
		long n = control.sql("""
			INSERT INTO sign_in_failure(key, failures, window_end) VALUES (:k, 1, now() + make_interval(mins => :w))
			ON CONFLICT (key) DO UPDATE SET
			  failures = CASE WHEN sign_in_failure.window_end > now() THEN sign_in_failure.failures + 1 ELSE 1 END,
			  window_end = CASE WHEN sign_in_failure.window_end > now() THEN sign_in_failure.window_end ELSE now() + make_interval(mins => :w) END
			RETURNING failures""")
			.param("k", key).param("w", windowMinutes).query(Long.class).single();
		return n <= limit;
	}

	/** Takes back one attempt that succeeded (used for the per-address count, which only failures should fill). */
	public void refund(String key) {
		control.sql("UPDATE sign_in_failure SET failures = greatest(failures - 1, 0) WHERE key = :k AND window_end > now()")
			.param("k", key).update();
	}

	public void clear(String key) { control.sql("DELETE FROM sign_in_failure WHERE key = :k").param("k", key).update(); }

	/** An expired window counts from zero anyway, so its row can go. Every task runs this; deleting twice is harmless. */
	@Scheduled(initialDelay = 5 * 60_000, fixedDelay = 60 * 60_000)
	public void pruneExpired() { control.sql("DELETE FROM sign_in_failure WHERE window_end < now()").update(); }
}
