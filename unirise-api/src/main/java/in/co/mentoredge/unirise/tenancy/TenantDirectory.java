package in.co.mentoredge.unirise.tenancy;

import java.util.Optional;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/** Reads the control plane: which tenants exist and where their databases are. */
@Component
public class TenantDirectory {
	private static final String SELECT = """
		SELECT i.id, i.slug, i.status, i.db_host, i.db_port, i.db_name, i.db_user
		FROM institution i""";
	private final JdbcClient control;
	private final String jdbcParams;
	private final SecretStore secrets;

	public TenantDirectory(@Qualifier("controlJdbc") JdbcClient control, AppProperties props, SecretStore secrets) {
		this.control = control;
		this.jdbcParams = props.tenants().jdbcParams();
		this.secrets = secrets;
	}

	public Optional<TenantInfo> bySlug(String slug) {
		return control.sql(SELECT + " WHERE i.slug = :slug").param("slug", slug).query(this::row).optional().map(this::withSecret);
	}

	public Optional<TenantInfo> byId(long id) {
		return control.sql(SELECT + " WHERE i.id = :id").param("id", id).query(this::row).optional().map(this::withSecret);
	}

	/** Display name of an institution (for sign-in responses). */
	public String name(long id) {
		return control.sql("SELECT name FROM institution WHERE id = :id").param("id", id).query(String.class).optional().orElse("");
	}

	public Optional<TenantInfo> byKeyHash(String keyHash) {
		return control.sql(SELECT + " JOIN institution_credential c ON c.institution_id = i.id WHERE c.key_hash = :h AND c.revoked_at IS NULL")
			.param("h", keyHash).query(this::row).optional().map(this::withSecret);
	}

	/** A live key's id, name and scope (full, read or sync), for the request filter (2026-12-01). */
	public record KeyInfo(long id, String name, String scope) {}

	public Optional<KeyInfo> keyInfo(String keyHash) {
		var k = control.sql("SELECT id, name, scope FROM institution_credential WHERE key_hash = :h AND revoked_at IS NULL").param("h", keyHash)
			.query((r, n) -> new KeyInfo(r.getLong(1), r.getString(2), r.getString(3))).optional();
		// When it was last used, for the Office's list of keys (at most one write a minute per key).
		k.ifPresent(x -> control.sql("UPDATE institution_credential SET last_used_at = now() WHERE id = :id AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')").param("id", x.id()).update());
		return k;
	}

	public record TokenHit(TenantInfo tenant, long userId) {}

	/** A live token of the given kind; an invitation token is marked used by the caller. */
	public Optional<TokenHit> byToken(String tokenHash, String kind) {
		return control.sql(SELECT + " JOIN user_token t ON t.institution_id = i.id WHERE t.token_hash = :h AND t.kind = :k AND t.expires_at > now() AND (t.kind = 'session' OR t.used_at IS NULL)")
			.param("h", tokenHash).param("k", kind)
			.query(this::row).optional().map(this::withSecret)
			.map(t -> new TokenHit(t, control.sql("SELECT app_user_id FROM user_token WHERE token_hash = :h").param("h", tokenHash).query(Long.class).single()));
	}

	public java.util.List<TenantInfo> all() {
		return control.sql(SELECT + " WHERE i.status NOT IN ('provisioning','closed') ORDER BY i.slug").query(this::row).list().stream().map(this::withSecret).filter(java.util.Objects::nonNull).toList();
	}

	private record Row(long id, String slug, String status, String host, int port, String db, String user) {}

	private Row row(java.sql.ResultSet r, int n) throws java.sql.SQLException {
		return new Row(r.getLong("id"), r.getString("slug"), r.getString("status"), r.getString("db_host"), r.getInt("db_port"),
			r.getString("db_name"), r.getString("db_user"));
	}

	/**
	 * The password comes from the secret store (Secrets Manager on AWS), not from the control-plane database. It is looked
	 * up only after the row has been read and its connection returned: looking it up inside the row mapper held one
	 * connection while asking for a second, so a burst of sign-ins could take every connection and wait on itself
	 * (found 2026-12-03: 12 sign-ins at once gave 500s after 30 seconds). As before, an institution with no stored
	 * password (a deleted one) is treated as not found.
	 */
	private TenantInfo withSecret(Row x) {
		String password = secrets.get(x.slug()).orElse(null);
		if (password == null) return null;
		return new TenantInfo(x.id(), x.slug(), x.status(), x.host(), x.port(), x.db(), x.user(), password, jdbcParams);
	}
}
