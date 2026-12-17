package in.co.mentoredge.unirise.api;

import static org.junit.jupiter.api.Assertions.*;

import in.co.mentoredge.unirise.api.PublicationLookup.Author;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The comparisons behind the Crossref / OpenAlex checks of publications (2026-12-14). */
class PublicationChecksTest {
	private static Author a(String given, String family, String orcid) { return new Author((given + " " + family).trim(), given, family, orcid, List.of(), ""); }

	@Test
	void findsTheFacultyMemberAmongTheAuthors() {
		List<Author> authors = List.of(a("Ravi", "Kumar", ""), a("R. K.", "Sharma", ""), a("Priya", "Nair", "0000-0002-1825-0097"));
		assertEquals(1, PublicationChecks.authorIndex(authors, "Rajesh Kumar Sharma", ""));   // initials, as journals print them
		assertEquals(1, PublicationChecks.authorIndex(authors, "Dr. Rajesh Sharma", ""));     // title dropped
		assertEquals(2, PublicationChecks.authorIndex(authors, "P. Nair", "0000-0002-1825-0097"));        // ORCID and surname
		assertEquals(-1, PublicationChecks.authorIndex(authors, "Someone Else", "0000-0002-1825-0097"));  // an ORCID alone is not enough
		assertEquals(-1, PublicationChecks.authorIndex(authors, "Anita Sharma", ""));         // same surname, other initial
		assertEquals(0, PublicationChecks.authorIndex(List.of(new Author("Kumar Ravi", "", "Kumar Ravi", "", List.of(), "")), "Ravi Kumar", "")); // name order swapped
	}

	@Test
	void recognisesTheInstitutionInAnAffiliation() {
		assertTrue(PublicationChecks.sameInstitution("Dept. of CSE, ABC Institute of Technology, Mangaluru, India", "ABC Institute of Technology"));
		assertFalse(PublicationChecks.sameInstitution("XYZ University, Mangaluru", "ABC Institute of Technology"));
		assertFalse(PublicationChecks.sameInstitution("Indian Institute of Science", "Indian Institute of Technology"));
	}

	@Test
	void comparesTitlesAndNormalisesDois() {
		assertTrue(PublicationChecks.similar("Soil moisture sensing with low-cost probes", "Soil Moisture Sensing With Low Cost Probes.", 0.8));
		assertFalse(PublicationChecks.similar("Soil moisture sensing", "Deep learning for image retrieval", 0.8));
		assertEquals("10.1038/nature14539", PublicationLookup.normalize("https://doi.org/10.1038/NATURE14539"));
		assertEquals("10.1038/nature14539", PublicationLookup.normalize("doi: 10.1038/nature14539"));
		assertEquals("", PublicationLookup.normalize("https://example.com/paper"));
		assertEquals("12345679", PublicationLookup.issn("1234-5679"));
	}

	@Test
	void readsCitationImpactWithoutGuessing() {
		var json = tools.jackson.databind.json.JsonMapper.builder().build();
		var full = PublicationLookup.impact(json.readTree("""
			{"cited_by_count":40,"fwci":1.23456,"citation_normalized_percentile":{"value":0.995,"is_in_top_1_percent":true,"is_in_top_10_percent":true},
			 "counts_by_year":[{"year":2026,"cited_by_count":9},{"year":2024,"cited_by_count":0}],
			 "open_access":{"oa_status":"GOLD","oa_url":"https://journal.example.org/a.pdf"},
			 "primary_topic":{"display_name":"COVID-19 <i>Clinical</i>  Research","subfield":{"display_name":"Infectious Diseases"},"field":{"display_name":"Medicine"},"domain":{"display_name":"Health Sciences"}},
			 "sustainable_development_goals":[{"id":"https://metadata.un.org/sdg/3","score":0.98},{"id":"https://metadata.un.org/sdg/18","score":0.9},{"id":"https://metadata.un.org/sdg/4","score":0.39}]}"""));
		assertEquals(40, full.citedBy());
		assertEquals(1.23, full.fwci());
		assertEquals(1, full.top());   // top 1% wins over top 10%
		assertEquals(java.util.Map.of(2024, 0, 2026, 9), full.byYear());
		assertEquals("gold", full.oaStatus());
		assertEquals("https://journal.example.org/a.pdf", full.oaUrl());
		assertEquals(new PublicationLookup.Topic("COVID-19 Clinical Research", "Infectious Diseases", "Medicine", "Health Sciences"), full.topic());   // markup removed
		assertEquals(java.util.List.of(3), full.sdgs());   // no goal 18; goal 4 below the bar

		var odd = PublicationLookup.impact(json.readTree("""
			{"cited_by_count":2,"fwci":-1,"citation_normalized_percentile":{"value":1.7},"counts_by_year":[{"year":"x","cited_by_count":1}],
			 "open_access":{"oa_status":"platinum","oa_url":"javascript:alert(1)"}}"""));
		assertNull(odd.fwci());
		assertNull(odd.percentile());
		assertNull(odd.top());
		assertTrue(odd.byYear().isEmpty());
		assertNull(odd.oaStatus());
		assertNull(odd.oaUrl());   // only web links are kept
		assertNull(odd.topic());
		assertTrue(odd.sdgs().isEmpty());
		assertNull(PublicationLookup.impact(json.readTree("{\"cited_by_count\":1,\"open_access\":{\"oa_status\":\"closed\",\"oa_url\":\"https://x.org/p\"}}")).oaUrl());
	}

	@Test
	void readsIntegrityNoticesFromCrossref() {
		var json = tools.jackson.databind.json.JsonMapper.builder().build();
		var both = PublicationLookup.notice(json.readTree("""
			[{"type":"expression_of_concern","DOI":"10.1000/eoc","source":"publisher","updated":{"date-parts":[[2024,3]]}},
			 {"type":"retraction","DOI":"https://doi.org/10.1000/ret","source":"retraction-watch","updated":{"date-parts":[[2025,1,15]]}},
			 {"type":"correction","DOI":"10.1000/cor","updated":{"date-parts":[[2026,1,1]]}}]"""));
		assertEquals(new PublicationLookup.Notice("retraction", "10.1000/ret", "2025-01-15", "retraction-watch"), both);   // the most serious one
		assertNull(PublicationLookup.notice(json.readTree("[{\"type\":\"correction\"},{\"type\":\"erratum\"}]")));
		assertNull(PublicationLookup.notice(json.readTree("""
			[{"type":"retraction","updated":{"date-parts":[[2023,5,2]]}},{"type":"reinstatement","updated":{"date-parts":[[2024,1,9]]}}]""")));   // retracted, then reinstated
		var eoc = PublicationLookup.notice(json.readTree("[{\"type\":\"expression-of-concern\",\"updated\":{\"date-parts\":[[2024,13]]}}]"));
		assertEquals("expression_of_concern", eoc.type());
		assertEquals("2024", eoc.date());   // no month 13
		assertEquals("publisher", eoc.source());
		assertNull(eoc.noticeDoi());
		assertTrue(PublicationLookup.impact(json.readTree("{\"cited_by_count\":1,\"is_retracted\":true}")).retracted());
		assertFalse(PublicationLookup.impact(json.readTree("{\"cited_by_count\":1}")).retracted());
	}
}
