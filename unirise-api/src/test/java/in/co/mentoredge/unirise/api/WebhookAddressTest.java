package in.co.mentoredge.unirise.api;

import static org.junit.jupiter.api.Assertions.*;

import java.net.InetAddress;
import org.junit.jupiter.api.Test;

/** Addresses that reach a private network through an IPv6 wrapper are refused (literals only, no DNS). */
class WebhookAddressTest {
	private static boolean priv(String literal) throws Exception { return Webhooks.privateAddress(InetAddress.getByName(literal)); }

	@Test
	void ipv4InsideIpv6WrappersIsCheckedAsIpv4() throws Exception {
		assertTrue(priv("64:ff9b::7f00:1"), "NAT64 to 127.0.0.1");
		assertTrue(priv("64:ff9b::a00:1"), "NAT64 to 10.0.0.1");
		assertTrue(priv("2002:7f00:1::"), "6to4 to 127.0.0.1");
		assertTrue(priv("::ffff:10.0.0.1"), "IPv4-mapped 10.0.0.1");
		assertTrue(priv("::ffff:192.168.1.5"), "IPv4-mapped 192.168.1.5");
		assertTrue(priv("2001:0:1::1"), "Teredo is refused");
		assertFalse(priv("64:ff9b::808:808"), "NAT64 to 8.8.8.8 is public");
		assertFalse(priv("2002:808:808::"), "6to4 to 8.8.8.8 is public");
		assertFalse(priv("::ffff:8.8.8.8"), "IPv4-mapped 8.8.8.8 is public");
	}

	@Test
	void theDeliveryConnectsOnlyToTheCheckedAddresses() throws Exception {
		var checked = java.util.List.of(InetAddress.getByName("93.184.216.34"));
		var dns = Webhooks.pinned("hooks.example.com", checked);
		// A second lookup gets the checked list, whatever DNS now says: a rebinding host cannot move the connection.
		assertEquals(checked, dns.lookup("hooks.example.com"));
		assertThrows(IllegalStateException.class, () -> dns.lookup("other.example.com"), "no other host is reachable through this delivery");
	}

	@Test
	void plainAddressesStillChecked() throws Exception {
		assertTrue(priv("10.1.2.3"));
		assertTrue(priv("172.20.0.1"));
		assertTrue(priv("100.64.0.1"), "carrier-grade NAT");
		assertTrue(priv("fd00::1"), "unique local");
		assertFalse(priv("93.184.216.34"));
	}
}
