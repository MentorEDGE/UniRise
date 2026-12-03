package in.co.mentoredge.unirise;

import static org.junit.jupiter.api.Assertions.*;

import in.co.mentoredge.unirise.TestApi.Caller;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;

/** A whole institution signing in from one network address, with the real limits (no test overrides). */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false" })
class CampusSignInTest {
	static final PostgreSQLContainer PG = new PostgreSQLContainer("postgres:16");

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

	@Test
	void aWholeCampusSigningInFromOneAddressIsNotRefused() throws Exception {
		TestApi api = new TestApi(port);
		var inst = api.provision("cmp", "office@cmp.example");
		Caller office = api.signIn(inst.officeEmail(), inst.officePassword());
		api.create("/api/org-units", office, "{\"type\":\"department\",\"name\":\"Physics\"}");
		String[] fac = api.createUser(office, "faculty", "Asha Rao", "asha@cmp.example", "CMP001", "Physics");
		for (int i = 0; i < 200; i++) assertEquals(200, api.login("asha@cmp.example", fac[1]).statusCode(), "sign-in " + i);
	}
}
