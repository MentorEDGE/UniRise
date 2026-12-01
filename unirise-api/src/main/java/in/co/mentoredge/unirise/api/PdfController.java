package in.co.mentoredge.unirise.api;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/**
 * PDF downloads of reports (2026-12-01). The website builds a report's tables from the records the person may see (as
 * for the CSV export) and sends them here; the server lays them out as a PDF with the institution's letterhead and page
 * numbers ({@link ReportPdf}). Downloads by the Office and management are in the audit log, like CSV exports.
 */
@RestController
@RequestMapping("/api/pdf")
public class PdfController {
	static final int MAX_SECTIONS = 40, MAX_COLUMNS = 30, MAX_CELLS = 200_000, MAX_CELL = 2000;
	private static final DateTimeFormatter WHEN = DateTimeFormatter.ofPattern("dd/MM/yyyy, h:mm a", Locale.ENGLISH);

	private final AccessService access;
	private final InstitutionSettings settings;
	private final AdminLog log;

	public PdfController(AccessService access, InstitutionSettings settings, AdminLog log) {
		this.access = access;
		this.settings = settings;
		this.log = log;
	}

	public record SectionIn(String heading, String note, List<Object> header, List<List<Object>> rows, List<Object> total, List<Boolean> numeric) {}
	public record ReportIn(String title, String subtitle, List<SectionIn> sections, List<String> notes) {}

	private static String cell(Object o) {
		String s = o == null ? "" : o instanceof Number n && n.doubleValue() == Math.rint(n.doubleValue()) && !(o instanceof Double d && d.isInfinite()) ? String.valueOf(n.longValue()) : String.valueOf(o);
		return s.length() > MAX_CELL ? s.substring(0, MAX_CELL) : s;
	}

	private static List<String> cells(List<Object> in) { return in == null ? List.of() : in.stream().map(PdfController::cell).toList(); }

	@PostMapping("/report")
	ResponseEntity<byte[]> report(@RequestBody(required = false) ReportIn b, HttpServletRequest req) throws IOException {
		Actor a = access.actor(req);
		String title = b == null || b.title() == null ? "" : InstitutionSender.oneLine(b.title());
		if (title.isEmpty() || title.length() > 200) throw RuleException.invalid("The report needs a title.");
		if (b.sections() == null || b.sections().isEmpty() || b.sections().size() > MAX_SECTIONS) throw RuleException.invalid("The report needs 1 to " + MAX_SECTIONS + " tables.");
		List<ReportPdf.Section> sections = new ArrayList<>();
		long cellCount = 0;
		for (SectionIn s : b.sections()) {
			List<String> header = cells(s.header());
			if (header.isEmpty() || header.size() > MAX_COLUMNS) throw RuleException.invalid("Each table needs 1 to " + MAX_COLUMNS + " columns.");
			List<List<String>> rows = new ArrayList<>();
			for (List<Object> r : s.rows() == null ? List.<List<Object>>of() : s.rows()) rows.add(cells(r));
			cellCount += (long) (rows.size() + 1) * header.size();
			if (cellCount > MAX_CELLS) throw RuleException.invalid("This report is too large for a PDF. Narrow it down, or export it as CSV.");
			sections.add(new ReportPdf.Section(s.heading() == null ? "" : InstitutionSender.oneLine(s.heading()), s.note() == null ? "" : s.note(), header, rows, cells(s.total()), s.numeric()));
		}
		String institution = Json.str(settings.get().get("institutionName"), 200);
		String generated = "Generated " + ZonedDateTime.now(ZoneId.of("Asia/Kolkata")).format(WHEN) + " IST" + (a.service() ? "" : " by " + a.name());
		List<String> notes = b.notes() == null ? List.of() : b.notes().stream().limit(10).map(n -> n.length() > 2000 ? n.substring(0, 2000) : n).toList();
		byte[] pdf = ReportPdf.render(new ReportPdf.Report(institution, title, b.subtitle() == null ? "" : b.subtitle(), generated, sections, notes));
		if (a.isAdmin() || a.isManagement()) log.record(a, "Report downloaded (PDF)", title, sections.stream().mapToInt(s -> s.rows().size()).sum() + " rows");
		return ResponseEntity.ok().contentType(MediaType.APPLICATION_PDF)
			.header(HttpHeaders.CONTENT_DISPOSITION, UploadController.disposition(title.replaceAll("[/\\\\:*?\"<>|]", "-") + ".pdf"))
			.header(HttpHeaders.CACHE_CONTROL, "no-store").body(pdf);
	}
}
