package in.co.mentoredge.unirise;

import static org.junit.jupiter.api.Assertions.*;

import in.co.mentoredge.unirise.TestApi.Caller;
import in.co.mentoredge.unirise.TestApi.Institution;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.text.PDFTextStripper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;

/** PDF downloads of reports (2026-12-01): letterhead, tables across pages with the header repeated, ₹, page numbers, limits, audit. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = { "app.admin-key=test-admin", "app.session.secure-cookie=false" })
class PdfReportTest {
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

	HttpResponse<byte[]> pdf(Caller c, String body) throws Exception {
		return TestApi.HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/pdf/report")).header("Content-Type", "application/json").header("X-RDMS", "1")
			.header("Cookie", c.cookie()).POST(HttpRequest.BodyPublishers.ofString(body)).build(), HttpResponse.BodyHandlers.ofByteArray());
	}

	@Test
	void aReportBecomesAPdfWithLetterheadPagesAndTotals() throws Exception {
		TestApi api = new TestApi(port);
		Institution abc = api.provision("abc", "office@abc.example");
		Caller office = api.signIn(abc.officeEmail(), abc.officePassword());
		StringBuilder rows = new StringBuilder();
		for (int i = 1; i <= 120; i++) rows.append(i > 1 ? "," : "").append("[\"Department ").append(i).append(" – Zoë Ñuñez\",").append(i).append(",\"₹").append(i * 1000).append("\"]");
		String body = "{\"title\":\"Grant Reports: Funding Agency wise\",\"subtitle\":\"Approved entries · 01/04/2025 to 31/03/2026\",\"sections\":[{\"heading\":\"By agency\",\"note\":\"A note\","
			+ "\"header\":[\"Agency\",\"Count\",\"Sanctioned (₹)\"],\"rows\":[" + rows + "],\"total\":[\"Total (unique)\",7260,\"₹72,60,000\"],\"numeric\":[false,true,true]}],\"notes\":[\"Check before submitting.\"]}";
		var r = pdf(office, body);
		assertEquals(200, r.statusCode(), new String(r.body()));
		assertEquals("application/pdf", r.headers().firstValue("Content-Type").orElse(""));
		assertTrue(new String(r.body(), 0, 5).startsWith("%PDF-"));
		try (var doc = Loader.loadPDF(r.body())) {
			assertTrue(doc.getNumberOfPages() >= 3, "120 rows run over several pages: " + doc.getNumberOfPages());
			String all = new PDFTextStripper().getText(doc);
			assertTrue(all.contains("ABC University") && all.contains("Grant Reports: Funding Agency wise") && all.contains("Approved entries · 01/04/2025 to 31/03/2026"), "letterhead");
			assertTrue(all.contains("₹72,60,000") && all.contains("Zoë Ñuñez") && all.contains("Total (unique)"), "₹, accents and the total print");
			assertTrue(all.contains("Page 1 of " + doc.getNumberOfPages()) && all.contains("Page " + doc.getNumberOfPages() + " of " + doc.getNumberOfPages()), "page numbers");
			var strip = new PDFTextStripper();
			strip.setStartPage(2);
			strip.setEndPage(2);
			assertTrue(strip.getText(doc).contains("Sanctioned (₹)"), "the header row is repeated on the next page");
			assertTrue(all.contains("Generated ") && all.contains(" IST by Office of Research"), "who and when");
		}
		// A character the font lacks prints as "?" instead of failing.
		assertEquals(200, pdf(office, "{\"title\":\"Odd\",\"sections\":[{\"header\":[\"A\"],\"rows\":[[\"हिन्दी 😀\"]]}]}").statusCode());
		// Limits: no title, no tables, too many columns.
		assertEquals(400, pdf(office, "{\"sections\":[{\"header\":[\"A\"],\"rows\":[]}]}").statusCode());
		assertEquals(400, pdf(office, "{\"title\":\"T\",\"sections\":[]}").statusCode());
		assertEquals(400, pdf(office, "{\"title\":\"T\",\"sections\":[{\"header\":[" + "\"c\",".repeat(30) + "\"c\"],\"rows\":[]}]}").statusCode());
		assertTrue(api.call("GET", "/api/office/audit", office, null).body().contains("Report downloaded (PDF)"), "the download is in the audit log");
		assertEquals(401, TestApi.HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/pdf/report")).header("Content-Type", "application/json").header("X-RDMS", "1")
			.POST(HttpRequest.BodyPublishers.ofString(body)).build(), HttpResponse.BodyHandlers.discarding()).statusCode(), "signed-in users only");
	}
}
