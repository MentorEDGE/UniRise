package in.co.mentoredge.unirise.api;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDDocumentInformation;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDType0Font;

/**
 * A report as a PDF file (2026-12-01): the institution's name, the report's title and period, then its tables with the
 * header row repeated on every page, totals in bold, and "Page n of m" at the foot. A4, landscape when the tables are
 * wide. Noto Sans is embedded, so ₹ and accented names print correctly; a character the font lacks prints as "?".
 */
final class ReportPdf {
	record Section(String heading, String note, List<String> header, List<List<String>> rows, List<String> total, List<Boolean> numeric) {}
	record Report(String institution, String title, String subtitle, String generated, List<Section> sections, List<String> notes) {}

	private static final float MARGIN = 36, PAD = 3.5f;
	private static final float BODY = 8.5f, HEAD = 8.5f;
	private final PDDocument doc = new PDDocument();
	private final PDType0Font regular, bold;
	private final PDRectangle size;
	private final Map<Integer, Boolean> printable = new HashMap<>();
	private PDPage page;
	private PDPageContentStream out;
	private float y;

	private ReportPdf(boolean landscape) throws IOException {
		regular = font("NotoSans-Regular.ttf");
		bold = font("NotoSans-Bold.ttf");
		size = landscape ? new PDRectangle(PDRectangle.A4.getHeight(), PDRectangle.A4.getWidth()) : PDRectangle.A4;
	}

	private PDType0Font font(String name) throws IOException {
		try (InputStream in = ReportPdf.class.getResourceAsStream("/fonts/" + name)) {
			if (in == null) throw new IOException("Font missing: " + name);
			return PDType0Font.load(doc, in, true);
		}
	}

	/** The PDF bytes. */
	static byte[] render(Report r) throws IOException {
		int widest = r.sections().stream().mapToInt(s -> s.header().size()).max().orElse(1);
		ReportPdf pdf = new ReportPdf(widest > 6);
		try (pdf.doc) {
			PDDocumentInformation info = pdf.doc.getDocumentInformation();
			info.setTitle(r.title());
			info.setAuthor(r.institution());
			info.setCreator("UniRise");
			pdf.newPage();
			pdf.letterhead(r);
			for (Section s : r.sections()) pdf.section(s);
			for (String n : r.notes()) pdf.paragraph(n, pdf.regular, 8, 0.35f);
			pdf.out.close();
			pdf.footers(r);
			ByteArrayOutputStream bytes = new ByteArrayOutputStream();
			pdf.doc.save(bytes);
			return bytes.toByteArray();
		}
	}

	private float width() { return size.getWidth() - 2 * MARGIN; }

	private void newPage() throws IOException {
		if (out != null) out.close();
		page = new PDPage(size);
		doc.addPage(page);
		out = new PDPageContentStream(doc, page);
		y = size.getHeight() - MARGIN;
	}

	/** Text the font can print: control characters become spaces, missing glyphs "?". */
	private String clean(String s, PDType0Font f) {
		if (s == null) return "";
		StringBuilder b = new StringBuilder();
		s.replaceAll("[\\p{Cntrl}]", " ").codePoints().forEach(cp -> {
			boolean ok = printable.computeIfAbsent(cp * 2 + (f == bold ? 1 : 0), k -> {
				try { f.encode(new String(Character.toChars(cp))); return true; } catch (IOException | IllegalArgumentException e) { return false; }
			});
			b.append(ok ? new String(Character.toChars(cp)) : "?");
		});
		return b.toString();
	}

	private float textWidth(String s, PDType0Font f, float pt) {
		try { return f.getStringWidth(s) / 1000 * pt; } catch (IOException | IllegalArgumentException e) { return s.length() * pt * 0.55f; }
	}

	private void text(String s, PDType0Font f, float pt, float x, float atY, float grey) throws IOException {
		out.beginText();
		out.setNonStrokingColor(grey, grey, grey);
		out.setFont(f, pt);
		out.newLineAtOffset(x, atY);
		out.showText(s);
		out.endText();
		out.setNonStrokingColor(0f, 0f, 0f);
	}

	/** Words wrapped to a width; a word longer than the width is broken. */
	private List<String> wrap(String s, PDType0Font f, float pt, float w) {
		List<String> lines = new ArrayList<>();
		StringBuilder line = new StringBuilder();
		for (String word : clean(s, f).split(" ")) {
			if (word.isEmpty()) continue;
			String trial = line.isEmpty() ? word : line + " " + word;
			if (textWidth(trial, f, pt) <= w) { line = new StringBuilder(trial); continue; }
			if (!line.isEmpty()) { lines.add(line.toString()); line = new StringBuilder(); }
			while (textWidth(word, f, pt) > w && word.length() > 1) {
				int n = word.length();
				while (n > 1 && textWidth(word.substring(0, n), f, pt) > w) n--;
				lines.add(word.substring(0, n));
				word = word.substring(n);
			}
			line = new StringBuilder(word);
		}
		if (!line.isEmpty() || lines.isEmpty()) lines.add(line.toString());
		return lines;
	}

	private void paragraph(String s, PDType0Font f, float pt, float grey) throws IOException {
		for (String line : wrap(s, f, pt, width())) {
			if (y - pt * 1.4f < MARGIN + 20) newPage();
			y -= pt * 1.4f;
			text(line, f, pt, MARGIN, y, grey);
		}
	}

	private void letterhead(Report r) throws IOException {
		paragraph(r.institution(), bold, 15, 0f);
		y -= 2;
		paragraph(r.title(), bold, 12, 0.15f);
		if (r.subtitle() != null && !r.subtitle().isBlank()) paragraph(r.subtitle(), regular, 9, 0.3f);
		paragraph(r.generated(), regular, 8, 0.45f);
		y -= 6;
		out.setStrokingColor(0.75f, 0.75f, 0.75f);
		out.moveTo(MARGIN, y);
		out.lineTo(MARGIN + width(), y);
		out.stroke();
		y -= 4;
	}

	private void section(Section s) throws IOException {
		if (y < MARGIN + 80) newPage();
		if (s.heading() != null && !s.heading().isBlank()) { y -= 8; paragraph(s.heading(), bold, 10.5f, 0f); }
		if (s.note() != null && !s.note().isBlank()) paragraph(s.note(), regular, 8, 0.35f);
		y -= 4;
		if (s.rows().isEmpty()) { paragraph("None recorded.", regular, 8.5f, 0.4f); return; }
		float[] w = columns(s);
		row(s.header(), w, s, true, false);
		for (List<String> r : s.rows()) row(r, w, s, false, false);
		if (s.total() != null && !s.total().isEmpty()) row(s.total(), w, s, false, true);
	}

	/**
	 * Column widths: each column's natural width (its header and a typical cell), never narrower than its longest word when
	 * there is room, so words are not split; long text columns give up space first. Fills the page width exactly.
	 */
	private float[] columns(Section s) {
		int n = s.header().size();
		float[] want = new float[n], least = new float[n];
		for (int i = 0; i < n; i++) {
			float head = Math.min(textWidth(clean(s.header().get(i), bold), bold, HEAD), 110);
			float word = longestWord(s.header().get(i), bold, HEAD);
			List<Float> cells = new ArrayList<>();
			for (List<String> r : s.rows()) {
				if (i >= r.size()) continue;
				cells.add(textWidth(clean(r.get(i), regular), regular, BODY));
				word = Math.max(word, longestWord(r.get(i), regular, BODY));
			}
			if (s.total() != null && i < s.total().size()) word = Math.max(word, textWidth(clean(s.total().get(i), bold), bold, BODY) > 120 ? 0 : longestWord(s.total().get(i), bold, BODY));
			cells.sort(Float::compare);
			float typical = cells.isEmpty() ? 0 : cells.get((int) Math.floor((cells.size() - 1) * 0.9));
			least[i] = Math.min(Math.max(word, 20), 120) + 2 * PAD;
			want[i] = Math.max(Math.max(head, Math.min(typical, 260)) + 2 * PAD, least[i]);
		}
		float sumWant = 0, sumLeast = 0;
		for (int i = 0; i < n; i++) { sumWant += want[i]; sumLeast += least[i]; }
		float w = width();
		float[] out = new float[n];
		for (int i = 0; i < n; i++) {
			if (sumWant <= w) out[i] = want[i] * w / sumWant;                                                   // room to spare: widen all
			else if (sumLeast <= w) out[i] = least[i] + (want[i] - least[i]) * (w - sumLeast) / (sumWant - sumLeast); // shrink the long text first
			else out[i] = least[i] * w / sumLeast;                                                                 // very many columns: words must break
		}
		return out;
	}

	private float longestWord(String s, PDType0Font f, float pt) {
		float most = 0;
		for (String word : clean(s, f).split(" ")) most = Math.max(most, textWidth(word, f, pt));
		return most;
	}

	private void row(List<String> cells, float[] w, Section s, boolean header, boolean total) throws IOException {
		PDType0Font f = header || total ? bold : regular;
		float pt = header ? HEAD : BODY, lead = pt * 1.3f;
		List<List<String>> lines = new ArrayList<>();
		int most = 1;
		for (int i = 0; i < w.length; i++) {
			var l = wrap(i < cells.size() ? cells.get(i) : "", f, pt, w[i] - 2 * PAD);
			lines.add(l);
			most = Math.max(most, l.size());
		}
		float h = most * lead + 2 * PAD;
		if (y - h < MARGIN + 18) { // the foot of the page: continue on a new one, with the header row again
			newPage();
			if (!header) row(s.header(), w, s, true, false);
		}
		if (header || total) {
			out.setNonStrokingColor(header ? 0.9f : 0.95f, header ? 0.9f : 0.95f, header ? 0.93f : 0.95f);
			out.addRect(MARGIN, y - h, width(), h);
			out.fill();
			out.setNonStrokingColor(0f, 0f, 0f);
		}
		float x = MARGIN;
		for (int i = 0; i < w.length; i++) {
			boolean right = s.numeric() != null && i < s.numeric().size() && Boolean.TRUE.equals(s.numeric().get(i)); // numbers and their headers on the right
			float ly = y - PAD - pt;
			for (String line : lines.get(i)) {
				float lx = right ? x + w[i] - PAD - textWidth(line, f, pt) : x + PAD;
				text(line, f, pt, lx, ly, header ? 0.15f : 0f);
				ly -= lead;
			}
			x += w[i];
		}
		y -= h;
		out.setStrokingColor(0.82f, 0.82f, 0.82f);
		out.setLineWidth(0.5f);
		out.moveTo(MARGIN, y);
		out.lineTo(MARGIN + width(), y);
		out.stroke();
	}

	private void footers(Report r) throws IOException {
		int n = doc.getNumberOfPages();
		for (int i = 0; i < n; i++) {
			try (var c = new PDPageContentStream(doc, doc.getPage(i), PDPageContentStream.AppendMode.APPEND, true)) {
				out = c;
				String left = clean(r.institution() + " · " + r.title(), regular);
				while (left.length() > 10 && textWidth(left, regular, 7.5f) > width() - 80) left = left.substring(0, left.length() - 2);
				text(left, regular, 7.5f, MARGIN, MARGIN - 14, 0.45f);
				String right = "Page " + (i + 1) + " of " + n;
				text(right, regular, 7.5f, MARGIN + width() - textWidth(right, regular, 7.5f), MARGIN - 14, 0.45f);
			}
		}
	}
}
