package in.co.mentoredge.unirise.api;

import in.co.mentoredge.unirise.tenancy.TenantContext;
import in.co.mentoredge.unirise.tenancy.TenantDirectory;
import in.co.mentoredge.unirise.tenancy.TenantInfo;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Locale;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Reminders about grants ending (2026-12-15). A sanctioned grant that is still Ongoing ends its sanction date plus its
 * duration in months. 60 days before that, and again when the date has passed, the faculty member who entered it and
 * the Office of Research get a notification and an email: the faculty member to prepare the final report and
 * utilisation certificate, the Office to mark the grant Completed (or correct the dates if it was extended).
 * Each reminder is sent once (table grant_reminder); reminders are not sent for dates long past, so a first run does
 * not flood anyone about old grants.
 */
@Component
public class GrantReminders {
	private static final Logger LOG = LoggerFactory.getLogger(GrantReminders.class);
	static final int SOON_DAYS = 60, LATE_DAYS = 30;
	private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
	private static final DateTimeFormatter SHOWN = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);

	private final JdbcClient db;
	private final TenantDirectory directory;
	private final Records records;
	private final Notifier notifier;
	private final DecisionMail mail;

	public GrantReminders(@Qualifier("tenantJdbc") JdbcClient db, TenantDirectory directory, Records records, Notifier notifier, DecisionMail mail) {
		this.db = db;
		this.directory = directory;
		this.records = records;
		this.notifier = notifier;
		this.mail = mail;
	}

	/** Off in tests, which call remind() with the day they need. */
	@org.springframework.beans.factory.annotation.Value("${app.reminders.enabled:true}") private boolean enabled;

	/** Every few hours, for every open institution. */
	@Scheduled(initialDelay = 3 * 60_000, fixedDelay = 6 * 60 * 60_000)
	public void everyInstitution() {
		if (!enabled) return;
		LocalDate today = LocalDate.now(INDIA);
		for (TenantInfo t : directory.all()) {
			if (!t.status().matches("sandbox|pilot|active")) continue;
			try { TenantContext.run(t.slug(), () -> remind(today)); }
			catch (RuntimeException e) { LOG.warn("Grant reminders for {} skipped: {}", t.slug(), e.getMessage()); }
		}
	}

	/** The grant's end date, or null when it has no sanction date or duration. */
	static LocalDate endOf(Map<String, Object> g) {
		String from = Json.str(g.get("sanctionDate"));
		long months = Json.num(g.get("durationMonths")).longValue();
		if (from.isEmpty() || months <= 0) return null;
		try { return LocalDate.parse(from).plusMonths(months); } catch (java.time.format.DateTimeParseException e) { return null; }
	}

	/** Sends the reminders due on this day, in the current institution. Returns how many grants were reminded about. */
	public int remind(LocalDate today) {
		int sent = 0;
		for (Map<String, Object> g : records.all("grants")) {
			if (!"Approved".equals(g.get("status")) || !"Ongoing".equals(g.get("outcome"))) continue;
			LocalDate end = endOf(g);
			if (end == null) continue;
			long days = ChronoUnit.DAYS.between(today, end);
			String stage = days > 0 && days <= SOON_DAYS ? "soon" : days <= 0 && -days <= LATE_DAYS ? "ended" : null;
			if (stage == null) continue;
			String id = (String) g.get("id");
			int fresh = db.sql("INSERT INTO grant_reminder(record_id, stage, end_date) VALUES (:id, :s, :e) ON CONFLICT DO NOTHING")
				.param("id", id).param("s", stage).param("e", java.sql.Date.valueOf(end)).update();
			if (fresh == 0) continue; // already reminded (here or by another server)
			String owner = (String) g.get("facultyId"), name = Notifier.nameOf(g), date = end.format(SHOWN);
			String who = db.sql("SELECT coalesce(name, '') FROM researcher WHERE employee_id = :c").param("c", owner).query(String.class).optional().orElse(owner);
			String agency = Json.str(g.get("agency")).trim();
			String what = "grant " + id + (name.isEmpty() ? "" : " " + name) + (agency.isEmpty() ? "" : " (" + agency + ")");
			String title, facultyText, officeText;
			if (stage.equals("soon")) {
				title = "Grant ending soon: " + id;
				facultyText = "Your " + what + " ends on " + date + ", in " + days + " days. Plan the final report and the utilisation certificate, and tell the Office of Research if the project has been extended.";
				officeText = who + "’s " + what + " ends on " + date + ", in " + days + " days.";
			} else {
				title = "Grant period over: " + id;
				facultyText = "Your " + what + " reached its end date on " + date + ". Send the final report and the utilisation certificate to the Office of Research, or tell them if the project was extended.";
				officeText = who + "’s " + what + " reached its end date on " + date + ". Mark it Completed once the final report is in, or correct the dates if it was extended.";
			}
			notifier.faculty(owner, title, facultyText, "/grants");
			notifier.office(title, officeText, "/grants");
			mail.grantReminder(owner, title, facultyText, officeText);
			sent++;
		}
		return sent;
	}
}
