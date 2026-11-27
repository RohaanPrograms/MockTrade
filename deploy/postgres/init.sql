-- One PostgreSQL instance, two databases, two logins (PR2 Section 6: "separate credentials for S1 and S4").
-- Each login can connect only to its own database, so no service can read another service's data (connector C4).
-- Used by docker-compose (runs automatically on first start) and by scripts/local-postgres.sh.

CREATE ROLE s1_user LOGIN PASSWORD 's1_local_password';
CREATE ROLE s4_user LOGIN PASSWORD 's4_local_password';

CREATE DATABASE mocktrade_accounts OWNER s1_user;
CREATE DATABASE mocktrade_portfolio OWNER s4_user;

REVOKE CONNECT ON DATABASE mocktrade_accounts FROM PUBLIC;
REVOKE CONNECT ON DATABASE mocktrade_portfolio FROM PUBLIC;
GRANT CONNECT ON DATABASE mocktrade_accounts TO s1_user;
GRANT CONNECT ON DATABASE mocktrade_portfolio TO s4_user;
