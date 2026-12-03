-- The provider's stable id for each university sign-in method (Google "sub", Microsoft "oid" or "sub"), one per provider.
-- Single sign-on matches on it, not on the email, which a university can reuse for a different person.
ALTER TABLE account_login ADD COLUMN sso_google TEXT, ADD COLUMN sso_microsoft TEXT;
CREATE UNIQUE INDEX account_login_sso_google ON account_login (sso_google) WHERE sso_google IS NOT NULL;
CREATE UNIQUE INDEX account_login_sso_microsoft ON account_login (sso_microsoft) WHERE sso_microsoft IS NOT NULL;
