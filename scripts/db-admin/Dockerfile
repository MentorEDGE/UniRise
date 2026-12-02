# Debian 13 (trixie) and security updates: the Debian 12 image had vulnerabilities with no fix (Inspector, 2026-12-02).
# gosu is removed: the postgres image's own entrypoint uses it to drop root, but this image runs as postgres with its
# own entrypoint, and gosu brought the critical Go vulnerabilities.
FROM postgres:16-trixie
RUN export DEBIAN_FRONTEND=noninteractive && apt-get update && apt-get -y upgrade && apt-get install -y --no-install-recommends awscli ca-certificates \
    && rm -rf /var/lib/apt/lists/* /usr/local/bin/gosu
COPY scripts/db-admin/entrypoint.sh /usr/local/bin/unirise-db-admin
COPY scripts/tenant-backup.sh scripts/restore-drill.sh /scripts/
# chmod as a step of its own, so the image builds with or without BuildKit
RUN chmod 755 /usr/local/bin/unirise-db-admin /scripts/tenant-backup.sh /scripts/restore-drill.sh
USER postgres
ENTRYPOINT ["/usr/local/bin/unirise-db-admin"]
