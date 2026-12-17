package in.co.mentoredge.unirise.api;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

class JournalListsTest {
	@Test
	void issnsAreValidatedAndExcelsLostZerosPutBack() {
		assertEquals("00280836", JournalLists.issn("280836"));     // Excel turned 00280836 into a number
		assertEquals("00280836", JournalLists.issn("0028-0836"));
		assertEquals("12345679", JournalLists.issn("1234-5679"));
		assertEquals("", JournalLists.issn("1234-5678"));          // wrong check digit
		assertEquals("", JournalLists.issn("12"));
	}

	@Test
	void listsAreReadByTheirHeadings() {
		var scopus = JournalLists.parse("Sourcerecord ID,Source Title,Print-ISSN,E-ISSN,Active or Inactive,Titles discontinued by Scopus due to quality issues\n"
			+ "1,Nature,280836,14764687,Active,\n2,Old Journal,20493630,,Inactive,\n3,Bad Journal,03785955,,Active,Discontinued in 2024\n,,,,,\n");
		assertEquals(3, scopus.titles());
		assertEquals(List.of("00280836", "14764687", "20493630", "03785955"), scopus.issns());
		assertEquals(List.of("active", "active", "inactive", "discontinued"), scopus.statuses());
		var wos = JournalLists.parse("\"Journal title\",\"ISSN\",\"eISSN\",\"Publisher name\"\n\"NATURE\",\"0028-0836\",\"1476-4687\",\"NATURE PORTFOLIO\"\n");
		assertEquals(List.of("00280836", "14764687"), wos.issns());
		assertThrows(RuleException.class, () -> JournalLists.parse("Title,Publisher\nA,B\n"));
	}

	@Test
	void theIndexesAClaimNames() {
		assertEquals(List.of("scopus"), PublicationChecks.indexesClaimed("Scopus"));
		assertEquals(List.of("scopus", "wos"), PublicationChecks.indexesClaimed("Scopus + WoS"));
		assertEquals(List.of("wos"), PublicationChecks.indexesClaimed("Web of Science"));
		assertEquals(List.of(), PublicationChecks.indexesClaimed("UGC CARE"));
		assertEquals(List.of(), PublicationChecks.indexesClaimed("Not Indexed"));
	}
}
