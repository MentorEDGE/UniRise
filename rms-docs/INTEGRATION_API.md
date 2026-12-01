# UniRise integration API

For an institution's IT team connecting its own systems (HR, ERP, a research portal) to UniRise.

## Keys

The Office of Research creates a key under **Institution → Integrations** and gives it to you. It is shown once; UniRise stores only a scrambled form of it, so a lost key cannot be recovered. Ask the Office for a new one, and to revoke the old one.

Send the key in a header on every request:

```
X-API-Key: ur_…
```

| Key type | Can |
|---|---|
| Read | Read faculty profiles and records |
| Read and sync faculty | The above, plus create, update and mark faculty as left (`PUT /api/integration/faculty`) |

A read key gets `403` on any change. Every change made with a key is in the Office's audit log, under the name the Office gave the key ("Integration: HR system").

The base address is the institution's UniRise API, for example `https://api.dev-unirise.mentoredge.co.in`. Requests are rate-limited: at most 600 a minute from one calling address, and 120 of them may be changes. A faculty sync of up to 2,000 people is one request.

## Read faculty profiles

```
GET /api/integration/faculty
```

```json
{ "faculty": [ { "id": "EMP1001", "title": "Dr.", "name": "Asha Rao", "designation": "Professor", "department": "Physics",
  "email": "asha@uni.edu", "phone": "", "joiningDate": "2019-07-01", "orcid": "", "scopusId": "", "active": true } ] }
```

`id` is the employee code. Former faculty have `"active": false`, `exitReason` and `exitDate`.

## Sync faculty from HR (read and sync keys)

```
PUT /api/integration/faculty
Content-Type: application/json

{
  "faculty": [
    { "employeeCode": "EMP1001", "name": "Asha Rao", "email": "asha@uni.edu", "department": "Physics", "designation": "Professor" },
    { "employeeCode": "EMP1002", "active": false, "exitReason": "Retired", "exitDate": "2026-11-30" }
  ],
  "dryRun": true,
  "createAccounts": false,
  "invite": false
}
```

- **Matching:** people are matched by `employeeCode`. Only the fields you send are compared and updated: `name`, `email`, `designation`, `title`, `joiningDate`, `department`, `active`.
- **Department:** must be one of the institution's departments in UniRise, matched without regard to capitals. A new department is added by the Office first.
- **Leaving:** `"active": false` marks someone as former faculty and signs them out. `exitReason` is Retired, Resigned, Transferred or Other; `exitDate` is their last working day, defaulting to today. `"active": true` restores them.
- **New people:** with `"createAccounts": true`, someone not yet in UniRise gets a faculty account and profile (needs `name`, `email`, `department`). With `"invite": true` they are emailed a welcome from the Office of Research address; otherwise the Office gives them a temporary password.
- **Dry run:** `"dryRun": true` reports what would change and changes nothing. Run it first.
- **Batch size:** at most 2,000 people per call.

Answer:

```json
{ "dryRun": true,
  "summary": { "created": 1, "updated": 1, "unchanged": 40, "missing": 0, "error": 1 },
  "results": [
    { "employeeCode": "EMP1001", "result": "updated", "changed": ["designation"] },
    { "employeeCode": "EMP1002", "result": "updated", "changed": ["left"] },
    { "employeeCode": "EMP9999", "result": "error", "note": "Unknown department “Botany”. Add it in UniRise first (Institution & Departments)." } ] }
```

`missing` means the person is not in UniRise and `createAccounts` was not set.

## Read records

```
GET /api/integration/records?kind=publications&since=2026-11-01T00:00:00Z&status=Approved
```

- **kind:** `publications`, `grants`, `seedMoney`, `fdps`, `conferences`, `awards` or `ipr`.
- **status:** `Approved` (the default), `Submitted`, `UnderReview`, `Rework`, `Rejected`, or `any`.
- **since:** only records changed after this time. Results come oldest change first, at most 1,000 per call. When `"more": true`, call again with `since` set to the last record's `updatedAt`.

Each record has `id`, `facultyId` (the owner's employee code), `status`, `createdAt`, `updatedAt`, `history`, the fields of its kind, and the institution's own fields under `custom`.

## Webhooks

The Office sets an address (https only) and chooses events under **Institution → Integrations**. UniRise then sends a `POST` to that address for each event:

```
Content-Type: application/json
X-UniRise-Event: record.approved
X-UniRise-Delivery: dlv_3f9c…
X-UniRise-Timestamp: 1764567000
X-UniRise-Signature: sha256=5b1e…

{ "id": "dlv_3f9c…", "event": "record.approved", "occurredAt": "2026-12-01T07:30:00Z", "institution": "abc",
  "data": { "kind": "publications", "recordId": "PUB1001", "title": "…", "facultyId": "EMP1001", "status": "Approved", "remark": "" } }
```

| Event | When |
|---|---|
| `record.submitted` | An entry is submitted or resubmitted (`data.resubmitted`) |
| `record.approved`, `record.changes_requested`, `record.rejected` | The Office decides on an entry |
| `profile.submitted` | A faculty member submits a profile update |
| `profile.approved`, `profile.changes_requested`, `profile.rejected` | The Office decides on a profile update |
| `ping` | The Office sends a test |

**Check every message.** Compute HMAC-SHA256 of `<X-UniRise-Timestamp>.<raw body>` with the webhook secret, and compare it with the hex after `sha256=` using a constant-time comparison. Refuse messages whose timestamp is more than 5 minutes old. The secret is shown to the Office once; it can make a new one at any time.

```python
import hmac, hashlib, time
def genuine(secret: str, timestamp: str, body: bytes, signature: str) -> bool:
    if abs(time.time() - int(timestamp)) > 300: return False
    expected = "sha256=" + hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
```

**Answering.** Reply with any 2xx status within 10 seconds. Anything else, or no answer, is tried again after 1 and 5 minutes. The same message can arrive more than once, so use `X-UniRise-Delivery` to ignore repeats. Redirects are not followed.

**Addresses.** An address on a private network (10.x, 192.168.x, 172.16-31.x, loopback, link-local, carrier-grade NAT) is refused, both when saved and before each delivery.
