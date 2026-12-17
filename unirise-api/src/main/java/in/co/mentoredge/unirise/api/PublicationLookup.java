package in.co.mentoredge.unirise.api;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Pattern;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * A published paper's details from its DOI (2026-12-14), from two free public sources: Crossref (the DOI registry:
 * title, journal, ISSN, date, authors) and OpenAlex (each author's ORCID and institution, open access). Only the DOI is
 * sent, to these two fixed addresses; no personal data. Results are kept for a day so a form and a check of the same
 * paper ask once.
 */
@Service
public class PublicationLookup {
	/** A DOI as registered: "10.", a 4-9 digit prefix, "/", then any non-space characters. */
	static final Pattern DOI = Pattern.compile("^10\\.\\d{4,9}/\\S{1,200}$");
	static final String CROSSREF = "https://api.crossref.org/works/", OPENALEX = "https://api.openalex.org/works/doi:";
	private static final Duration KEEP = Duration.ofHours(24);
	private static final int MAX_CACHED = 2000;

	/** Fetches a URL: the body, or null when the source has no such DOI (404). Throws when the source can't be reached. */
	public interface Fetcher { String get(String url) throws IOException; }

	public record Author(String name, String given, String family, String orcid, List<String> institutions, String country) {}
	/** What the sources say about a DOI. entryType uses the website's names (Journal Article, Conference Paper, ...). */
	public record Found(String doi, String entryType, String title, String venue, List<String> issns, Integer year, Integer month,
		List<Author> authors, Boolean openAccess, String publisher, List<String> sources, Event event) {}
	/** The conference a proceedings paper was presented at, as Crossref registers it (dates as yyyy-mm-dd; any part may be empty). */
	public record Event(String name, String place, String from, String to) {
		static final Event NONE = new Event("", "", "", "");
	}
	/** One of a researcher's works as OpenAlex lists it under their ORCID. */
	public record Work(String doi, String title, Integer year, String entryType, String venue) {}

	/** Neither source could be reached (network, timeout, outage): the paper is not known to be missing. */
	public static class Unavailable extends RuntimeException { Unavailable(String m) { super(m); } }

	private static final JsonMapper JSON = JsonMapper.builder().build();
	private final OkHttpClient http = new OkHttpClient.Builder().connectTimeout(Duration.ofSeconds(5)).callTimeout(Duration.ofSeconds(12)).followRedirects(false).build();
	/** A researcher's list of works takes OpenAlex several seconds (measured 5-10 s for 100-200 works, 2026-12-15). */
	private final OkHttpClient slowHttp = http.newBuilder().callTimeout(Duration.ofSeconds(30)).build();
	private final String userAgent, openAlexKey;
	private final boolean enabled;

	/** False in tests and where look-ups are switched off. */
	public boolean enabled() { return enabled; }
	private volatile Fetcher fetcher = this::fetch;
	private final Map<String, Object[]> cache = java.util.Collections.synchronizedMap(new LinkedHashMap<>(256, 0.75f, true) {
		@Override protected boolean removeEldestEntry(Map.Entry<String, Object[]> e) { return size() > MAX_CACHED; }
	});

	public PublicationLookup(@Value("${app.lookup.mailto:}") String mailto, @Value("${app.lookup.openalex-key:}") String openAlexKey,
		@Value("${app.lookup.enabled:true}") boolean enabled) {
		// Crossref asks automated clients to say who they are; a contact address is added only when the operator sets one.
		this.userAgent = "UniRise/1.0 (research information management)" + (mailto.isBlank() ? "" : " mailto:" + mailto.trim());
		this.openAlexKey = openAlexKey.trim();
		this.enabled = enabled;
		if (!enabled) this.fetcher = url -> { throw new IOException("Publication look-ups are switched off."); }; // tests: never the internet
	}

	/** For tests: answers from canned responses instead of the internet. */
	public void useFetcher(Fetcher f) { this.fetcher = f; cache.clear(); }

	/** The DOI in its plain form (10.xxxx/...), lower-case, from a DOI, a doi: label or a doi.org link; "" when it isn't one. */
	public static String normalize(String raw) {
		String s = raw == null ? "" : raw.trim();
		s = s.replaceFirst("(?i)^https?://(dx\\.)?doi\\.org/", "").replaceFirst("(?i)^doi:\\s*", "");
		s = java.net.URLDecoder.decode(s.replace("+", "%2B"), StandardCharsets.UTF_8).trim().toLowerCase();
		return DOI.matcher(s).matches() ? s : "";
	}

	/** The paper, empty when neither source knows the DOI. Throws Unavailable when the sources could not be asked. */
	public Optional<Found> lookup(String doi) {
		String d = normalize(doi);
		if (d.isEmpty()) return Optional.empty();
		Object[] hit = cache.get(d);
		if (hit != null && Instant.now().isBefore((Instant) hit[0])) return Optional.ofNullable((Found) hit[1]);
		String enc = URLEncoder.encode(d, StandardCharsets.UTF_8);
		JsonNode cr = null, oa = null;
		int failed = 0;
		try { cr = parse(fetcher.get(CROSSREF + enc)); } catch (IOException e) { failed++; }
		try { oa = parse(fetcher.get(OPENALEX + enc + (openAlexKey.isEmpty() ? "" : "?api_key=" + URLEncoder.encode(openAlexKey, StandardCharsets.UTF_8)))); } catch (IOException e) { failed++; }
		if (failed == 2 || (failed == 1 && cr == null && oa == null)) throw new Unavailable("Crossref and OpenAlex could not be reached. Try again later.");
		Found f = merge(d, cr == null ? null : cr.path("message"), oa);
		cache.put(d, new Object[] { Instant.now().plus(KEEP), f });
		return Optional.ofNullable(f);
	}

	private String fetch(String url) throws IOException {
		Request req = new Request.Builder().url(url).header("User-Agent", userAgent).header("Accept", "application/json").get().build();
		try (Response res = (url.contains("/works?") ? slowHttp : http).newCall(req).execute()) {
			if (res.code() == 404) return null;
			if (!res.isSuccessful() || res.body() == null) throw new IOException("HTTP " + res.code());
			if (res.body().contentLength() > 4_000_000L) throw new IOException("Response too large");
			String body = res.body().string();
			if (body.length() > 4_000_000) throw new IOException("Response too large");
			return body;
		}
	}

	private static JsonNode parse(String body) throws IOException {
		if (body == null) return null;
		try { return JSON.readTree(body); } catch (tools.jackson.core.JacksonException e) { throw new IOException("Unreadable response", e); }
	}

	/** One record from both sources: Crossref for the bibliographic details, OpenAlex for ORCID and institutions. */
	static Found merge(String doi, JsonNode cr, JsonNode oa) {
		boolean hasCr = cr != null && !cr.isMissingNode() && cr.isObject(), hasOa = oa != null && oa.isObject() && oa.has("id");
		if (!hasCr && !hasOa) return null;
		List<String> sources = new ArrayList<>();
		if (hasCr) sources.add("Crossref");
		if (hasOa) sources.add("OpenAlex");
		String title = hasCr ? clean(first(cr.path("title"))) : "";
		if (title.isEmpty() && hasOa) title = clean(oa.path("title").asString(""));
		String venue = hasCr ? clean(first(cr.path("container-title"))) : "";
		JsonNode src = hasOa ? oa.path("primary_location").path("source") : null;
		if (venue.isEmpty() && src != null) venue = clean(src.path("display_name").asString(""));
		LinkedHashSet<String> issns = new LinkedHashSet<>();
		if (hasCr) for (JsonNode n : cr.path("ISSN")) issns.add(issn(n.asString()));
		if (src != null) for (JsonNode n : src.path("issn")) issns.add(issn(n.asString()));
		issns.remove("");
		Integer year = null, month = null;
		if (hasCr) for (String k : List.of("published-print", "published-online", "issued", "published")) {
			JsonNode parts = cr.path(k).path("date-parts").path(0);
			if (parts.isArray() && parts.size() > 0 && parts.get(0).isInt()) { year = parts.get(0).asInt(); month = parts.size() > 1 && parts.get(1).isInt() ? parts.get(1).asInt() : null; break; }
		}
		if (year == null && hasOa && oa.path("publication_year").isInt()) year = oa.path("publication_year").asInt();
		String type = hasCr ? cr.path("type").asString("") : "";
		String entryType = typeOf(type);
		if (entryType == null && hasOa) entryType = switch (oa.path("type").asString("")) { case "article" -> "Journal Article"; case "book-chapter" -> "Book Chapter"; case "book" -> "Book"; case "report" -> "Technical Report"; default -> null; };
		List<Author> authors = authors(hasCr ? cr.path("author") : null, hasOa ? oa.path("authorships") : null);
		Boolean open = hasOa && oa.path("open_access").has("is_oa") ? oa.path("open_access").path("is_oa").asBoolean() : null;
		String publisher = hasCr ? clean(cr.path("publisher").asString("")) : "";
		Event event = Event.NONE;
		if (hasCr && cr.path("event").isObject()) {
			JsonNode e = cr.path("event");
			event = new Event(clean(e.path("name").asString("")), clean(e.path("location").asString("")), date(e.path("start")), date(e.path("end")));
		}
		return new Found(doi, entryType, title, venue, new ArrayList<>(issns), year, month, authors, open, publisher, sources, event);
	}

	/** Authors in order: names from Crossref (or OpenAlex), ORCID and institutions from OpenAlex, matched by position and surname. */
	private static List<Author> authors(JsonNode cr, JsonNode oa) {
		List<Author> out = new ArrayList<>();
		List<JsonNode> oaList = new ArrayList<>();
		if (oa != null) oa.forEach(oaList::add);
		int n = cr != null && cr.size() > 0 ? cr.size() : oaList.size();
		for (int i = 0; i < Math.min(n, 100); i++) {
			String given = "", family = "", name = "", orcid = "";
			List<String> inst = new ArrayList<>();
			String country = "";
			if (cr != null && cr.size() > 0) {
				JsonNode a = cr.get(i);
				given = clean(a.path("given").asString(""));
				family = clean(a.path("family").asString(a.path("name").asString("")));
				name = (given + " " + family).trim();
				orcid = orcid(a.path("ORCID").asString(""));
				for (JsonNode af : a.path("affiliation")) { String s = clean(af.path("name").asString("")); if (!s.isEmpty()) inst.add(s); }
			}
			JsonNode o = i < oaList.size() ? oaList.get(i) : null;
			if (o != null && !family.isEmpty() && !Checks.norm(o.path("author").path("display_name").asString("")).contains(Checks.norm(family))) o = byName(oaList, family);
			if (o != null) {
				if (name.isEmpty()) { name = clean(o.path("author").path("display_name").asString("")); family = name.contains(" ") ? name.substring(name.lastIndexOf(' ') + 1) : name; given = name.contains(" ") ? name.substring(0, name.lastIndexOf(' ')) : ""; }
				if (orcid.isEmpty()) orcid = orcid(o.path("author").path("orcid").asString(""));
				for (JsonNode in : o.path("institutions")) {
					String s = clean(in.path("display_name").asString(""));
					if (!s.isEmpty() && !inst.contains(s)) inst.add(s);
					if (country.isEmpty()) country = in.path("country_code").asString("");
				}
				for (JsonNode raw : o.path("raw_affiliation_strings")) { String s = clean(raw.asString("")); if (!s.isEmpty() && !inst.contains(s) && inst.size() < 8) inst.add(s); }
			}
			if (!name.isEmpty()) out.add(new Author(name, given, family, orcid, inst, country));
		}
		return out;
	}

	/** A full date (yyyy-mm-dd) from Crossref date-parts; "" unless year, month and day are all there and real. */
	static String date(JsonNode d) {
		JsonNode p = d.path("date-parts").path(0);
		if (!p.isArray() || p.size() < 3 || !p.get(0).isInt() || !p.get(1).isInt() || !p.get(2).isInt()) return "";
		try { return java.time.LocalDate.of(p.get(0).asInt(), p.get(1).asInt(), p.get(2).asInt()).toString(); } catch (java.time.DateTimeException e) { return ""; }
	}

	/** The website's entry type from a Crossref type name (journal-article, proceedings-article, ...); null when it has none. */
	static String typeOf(String crossrefType) {
		return switch (crossrefType) {
			case "journal-article" -> "Journal Article";
			case "proceedings-article" -> "Conference Paper";
			case "book-chapter" -> "Book Chapter";
			case "book", "monograph", "edited-book", "reference-book" -> "Book";
			case "report" -> "Technical Report";
			default -> null;
		};
	}

	/**
	 * A researcher's works with a DOI, newest first, as OpenAlex lists them under their ORCID (the latest 100). Only the
	 * ORCID is sent. Throws Unavailable when OpenAlex can't be reached.
	 */
	public List<Work> worksByOrcid(String orcidId) {
		String id = orcid(orcidId == null ? "" : orcidId);
		if (id.isEmpty()) return List.of();
		String url = "https://api.openalex.org/works?filter=author.orcid:" + id + ",has_doi:true&per-page=100&sort=publication_year:desc"
			+ "&select=doi,title,publication_year,type,primary_location" + (openAlexKey.isEmpty() ? "" : "&api_key=" + URLEncoder.encode(openAlexKey, StandardCharsets.UTF_8));
		JsonNode res;
		try { res = parse(fetcher.get(url)); } catch (IOException e) { throw new Unavailable("OpenAlex could not be reached. Try again later."); }
		List<Work> out = new ArrayList<>();
		if (res == null) return out;
		for (JsonNode w : res.path("results")) {
			String doi = normalize(w.path("doi").asString(""));
			if (doi.isEmpty()) continue;
			String type = typeOf(w.path("type_crossref").asString(""));
			if (type == null) type = switch (w.path("type").asString("")) { case "article" -> "Journal Article"; case "book-chapter" -> "Book Chapter"; case "book" -> "Book"; case "report" -> "Technical Report"; default -> null; };
			Integer year = w.path("publication_year").isInt() ? w.path("publication_year").asInt() : null;
			out.add(new Work(doi, clean(w.path("title").asString("")), year, type, clean(w.path("primary_location").path("source").path("display_name").asString(""))));
		}
		return out;
	}

	/** DOIs per OpenAlex request for citation counts (OpenAlex allows up to 100 values in one filter). */
	static final int CITATION_BATCH = 50;

	/**
	 * A paper's citation count and impact in OpenAlex (2026-12-16, impact 2026-12-17). fwci: field-weighted citation
	 * impact, 1.0 being the world average for papers of the same field, year and type; percentile: where its citations
	 * rank among papers of its field and year (0 to 1); top: 1 or 10 when it is in the top 1% or 10% of those, else null;
	 * byYear: citations in each of the last ten years; oaStatus and oaUrl: whether and where a free full text exists.
	 */
	public record Impact(int citedBy, Double fwci, Double percentile, Integer top, Map<Integer, Integer> byYear, String oaStatus, String oaUrl,
		Topic topic, List<Integer> sdgs, boolean retracted) {}

	/**
	 * The paper's main research topic in OpenAlex's classification (2026-12-17), with the subfield, field and domain it
	 * belongs to, e.g. Neural Networks and Applications / Artificial Intelligence / Computer Science / Physical Sciences.
	 */
	public record Topic(String name, String subfield, String field, String domain) {}

	/** OpenAlex lists a goal from this score up; the same bar is kept here. */
	static final double SDG_MIN_SCORE = 0.4;

	private static final java.util.Set<String> OA_STATUSES = java.util.Set.of("diamond", "gold", "green", "hybrid", "bronze", "closed");

	/**
	 * Citations and impact of each paper in OpenAlex, by DOI; a DOI OpenAlex doesn't know is left out. Only the DOIs are
	 * sent, 50 to a request. Throws Unavailable when OpenAlex can't be reached.
	 */
	public Map<String, Impact> citationImpact(List<String> dois) {
		Map<String, Impact> out = new LinkedHashMap<>();
		List<String> clean = dois.stream().map(PublicationLookup::normalize).filter(d -> !d.isEmpty() && !d.contains(",") && !d.contains("|")).distinct().toList();
		for (int i = 0; i < clean.size(); i += CITATION_BATCH) {
			List<String> part = clean.subList(i, Math.min(clean.size(), i + CITATION_BATCH));
			String url = "https://api.openalex.org/works?filter=doi:" + String.join("%7C", part.stream().map(d -> URLEncoder.encode(d, StandardCharsets.UTF_8)).toList())
				+ "&select=doi,cited_by_count,fwci,citation_normalized_percentile,counts_by_year,open_access,primary_topic,sustainable_development_goals,is_retracted&per-page=" + CITATION_BATCH
				+ (openAlexKey.isEmpty() ? "" : "&api_key=" + URLEncoder.encode(openAlexKey, StandardCharsets.UTF_8));
			JsonNode res;
			try { res = parse(fetcher.get(url)); } catch (IOException e) { throw new Unavailable("OpenAlex could not be reached. Try again later."); }
			if (res == null) continue;
			for (JsonNode w : res.path("results")) {
				String doi = normalize(w.path("doi").asString(""));
				if (doi.isEmpty() || !w.path("cited_by_count").isInt()) continue;
				Impact got = impact(w);
				out.merge(doi, got, (a, b) -> a.citedBy() >= b.citedBy() ? a : b);   // the same DOI twice in OpenAlex: keep the fuller record
			}
		}
		return out;
	}

	/** One OpenAlex work as an Impact; anything missing or out of range is left empty rather than guessed. */
	static Impact impact(JsonNode w) {
		JsonNode f = w.path("fwci"), pc = w.path("citation_normalized_percentile");
		Double fwci = f.isNumber() && f.asDouble() >= 0 ? Math.round(f.asDouble() * 100) / 100.0 : null;
		Double pct = pc.path("value").isNumber() && pc.path("value").asDouble() >= 0 && pc.path("value").asDouble() <= 1 ? pc.path("value").asDouble() : null;
		Integer top = pc.path("is_in_top_1_percent").asBoolean(false) ? Integer.valueOf(1) : pc.path("is_in_top_10_percent").asBoolean(false) ? Integer.valueOf(10) : null;
		Map<Integer, Integer> byYear = new java.util.TreeMap<>();
		for (JsonNode y : w.path("counts_by_year"))
			if (y.path("year").isInt() && y.path("cited_by_count").isInt() && y.path("cited_by_count").asInt() >= 0) byYear.put(y.path("year").asInt(), y.path("cited_by_count").asInt());
		JsonNode oa = w.path("open_access");
		String status = oa.path("oa_status").asString("").toLowerCase();
		if (!OA_STATUSES.contains(status)) status = null;
		String link = oa.path("oa_url").asString("").trim();
		if (!link.matches("(?i)^https?://\\S{4,2000}$") || "closed".equals(status)) link = null;
		JsonNode t = w.path("primary_topic");
		String topicName = text(t.path("display_name"));
		Topic topic = topicName.isEmpty() ? null : new Topic(topicName, text(t.path("subfield").path("display_name")), text(t.path("field").path("display_name")), text(t.path("domain").path("display_name")));
		java.util.TreeSet<Integer> goals = new java.util.TreeSet<>();
		for (JsonNode g : w.path("sustainable_development_goals")) {
			var m = Pattern.compile("/sdg/(\\d{1,2})$").matcher(g.path("id").asString(""));
			if (m.find() && g.path("score").isNumber() && g.path("score").asDouble() >= SDG_MIN_SCORE) {
				int n = Integer.parseInt(m.group(1));
				if (n >= 1 && n <= 17) goals.add(n);
			}
		}
		return new Impact(w.path("cited_by_count").asInt(), fwci, pct, top, byYear, status, link, topic, List.copyOf(goals), w.path("is_retracted").asBoolean(false));
	}

	/**
	 * An editorial notice on a paper (2026-12-17): its kind (retraction, partial_retraction, withdrawal, removal,
	 * expression_of_concern), the notice's own DOI, its date (yyyy-mm-dd, or shorter, or "") and who recorded it in
	 * Crossref (retraction-watch, or the publisher).
	 */
	public record Notice(String type, String noticeDoi, String date, String source) {}

	/** Most serious first; corrections and errata are not integrity notices and are left out. */
	static int noticeRank(String type) {
		return switch (type) {
			case "retraction" -> 0;
			case "partial_retraction", "withdrawal", "removal" -> 1;
			case "expression_of_concern" -> 2;
			default -> -1;
		};
	}

	/**
	 * Retractions, withdrawals, removals and expressions of concern recorded in Crossref for the papers, by DOI (only
	 * DOIs with a notice are returned). Crossref carries the Retraction Watch database since 2023 besides the
	 * publishers' own notices. A retraction later reversed (a reinstatement dated on or after it) is not counted.
	 * Only the DOIs are sent, 50 to a request. Throws Unavailable when Crossref can't be reached.
	 */
	public Map<String, Notice> integrityNotices(List<String> dois) {
		Map<String, Notice> out = new LinkedHashMap<>();
		List<String> clean = dois.stream().map(PublicationLookup::normalize).filter(d -> !d.isEmpty() && !d.contains(",") && !d.contains("|")).distinct().toList();
		for (int i = 0; i < clean.size(); i += CITATION_BATCH) {
			List<String> part = clean.subList(i, Math.min(clean.size(), i + CITATION_BATCH));
			String url = "https://api.crossref.org/works?filter=" + String.join(",", part.stream().map(d -> "doi:" + URLEncoder.encode(d, StandardCharsets.UTF_8)).toList())
				+ "&select=DOI,updated-by&rows=" + CITATION_BATCH;
			JsonNode res;
			try { res = parse(fetcher.get(url)); } catch (IOException e) { throw new Unavailable("Crossref could not be reached. Try again later."); }
			if (res == null) continue;
			for (JsonNode w : res.path("message").path("items")) {
				String doi = normalize(w.path("DOI").asString(""));
				Notice n = notice(w.path("updated-by"));
				if (!doi.isEmpty() && n != null) out.put(doi, n);
			}
		}
		return out;
	}

	/** The most serious notice in a Crossref "updated-by" list, or null. */
	static Notice notice(JsonNode updatedBy) {
		Notice best = null;
		String reinstated = "";
		for (JsonNode u : updatedBy) {
			String type = u.path("type").asString("").trim().toLowerCase().replace('-', '_').replace(' ', '_');
			String date = partialDate(u.path("updated").path("date-parts"));
			if (type.equals("reinstatement")) { if (date.compareTo(reinstated) > 0) reinstated = date; continue; }
			if (noticeRank(type) < 0) continue;
			String noticeDoi = normalize(u.path("DOI").asString(""));
			Notice n = new Notice(type, noticeDoi.isEmpty() ? null : noticeDoi, date, text(u.path("source")).isEmpty() ? "publisher" : text(u.path("source")));
			if (best == null || noticeRank(type) < noticeRank(best.type()) || (noticeRank(type) == noticeRank(best.type()) && date.compareTo(best.date()) > 0)) best = n;
		}
		// Reinstated on or after the notice: the paper stands again.
		if (best != null && !reinstated.isEmpty() && !best.date().isEmpty() && reinstated.compareTo(best.date()) >= 0) return null;
		return best;
	}

	/** Crossref date-parts as yyyy, yyyy-mm or yyyy-mm-dd, as far as they go and are real; "" when there is no year. */
	static String partialDate(JsonNode parts) {
		JsonNode p = parts.path(0);
		if (!p.path(0).isInt() || p.path(0).asInt() < 1000 || p.path(0).asInt() > 9999) return "";
		int y = p.path(0).asInt();
		if (!p.path(1).isInt() || p.path(1).asInt() < 1 || p.path(1).asInt() > 12) return String.valueOf(y);
		int m = p.path(1).asInt();
		String ym = String.format("%04d-%02d", y, m);
		if (!p.path(2).isInt()) return ym;
		try { return java.time.LocalDate.of(y, m, p.path(2).asInt()).toString(); } catch (java.time.DateTimeException e) { return ym; }
	}

	/** A short text from OpenAlex, cleaned; "" when missing. */
	private static String text(JsonNode n) { String x = clean(n.asString("")); return x.length() > 200 ? x.substring(0, 200) : x; }

	private static JsonNode byName(List<JsonNode> oa, String family) {
		String f = Checks.norm(family);
		return oa.stream().filter(o -> Checks.norm(o.path("author").path("display_name").asString("")).contains(f)).findFirst().orElse(null);
	}

	private static String first(JsonNode arr) { return arr.isArray() && arr.size() > 0 ? arr.get(0).asString("") : arr.asString(""); }
	/** Text without markup (Crossref titles may carry <i>, <sub> and the like) and with single spaces. */
	static String clean(String s) { return s.replaceAll("<[^>]{1,40}>", "").replaceAll("\\s+", " ").trim(); }
	/** An ISSN as the website keeps it: 8 characters, no hyphen. */
	static String issn(String s) { String x = s.replaceAll("[^0-9Xx]", "").toUpperCase(); return x.length() == 8 ? x : ""; }
	static String orcid(String s) { var m = Pattern.compile("(\\d{4}-\\d{4}-\\d{4}-\\d{3}[\\dX])").matcher(s); return m.find() ? m.group(1) : ""; }

	/** Shared text comparisons for lookups and checks. */
	static final class Checks {
		/** Lower-case letters and digits only, single-spaced, accents removed. */
		static String norm(String s) {
			String x = java.text.Normalizer.normalize(s == null ? "" : s, java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "");
			return x.toLowerCase().replaceAll("[^a-z0-9]+", " ").trim();
		}
	}
}
