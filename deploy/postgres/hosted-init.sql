-- Creates the MockTrade logins and databases on a hosted PostgreSQL (Neon, IBM Cloud Databases, ...).
-- Run once as the provider's admin user, choosing a password for each login:
--
--   psql "<admin connection URL>" -v s1_password='<S1 password>' -v s4_password='<S4 password>' \
--        -f deploy/postgres/hosted-init.sql
--
-- Same result as init.sql (one database and one login per service, PR2 Section 6), but it works
-- for admin users that are not superusers.
\set ON_ERROR_STOP on

CREATE ROLE s1_user LOGIN PASSWORD :'s1_password';
CREATE ROLE s4_user LOGIN PASSWORD :'s4_password';

-- PostgreSQL 16+: an admin must be a member of a role before creating a database that role owns.
GRANT s1_user TO CURRENT_USER;
GRANT s4_user TO CURRENT_USER;

CREATE DATABASE mocktrade_accounts OWNER s1_user;
CREATE DATABASE mocktrade_portfolio OWNER s4_user;

-- Each login can connect only to its own database (connector C4).
REVOKE CONNECT ON DATABASE mocktrade_accounts FROM PUBLIC;
REVOKE CONNECT ON DATABASE mocktrade_portfolio FROM PUBLIC;
GRANT CONNECT ON DATABASE mocktrade_accounts TO s1_user;
GRANT CONNECT ON DATABASE mocktrade_portfolio TO s4_user;
