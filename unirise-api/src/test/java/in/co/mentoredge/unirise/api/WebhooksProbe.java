package in.co.mentoredge.unirise.api;

/** Test access to the webhook address check (no database needed). */
public class WebhooksProbe {
	private final Webhooks w = new Webhooks(null, null, false, 1000);

	public String problem(String url) { return w.problem(url); }
}
