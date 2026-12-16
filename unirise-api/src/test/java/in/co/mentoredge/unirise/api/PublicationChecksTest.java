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
}
