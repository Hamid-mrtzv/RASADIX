# The collector may hold the password of a database role

How many connections a PostgreSQL has left can only be asked of that PostgreSQL. Until now the
collector held no password of anything it watches. To count connections it needs one, so the
operator gives it a role that owns nothing, in `DATABASES`, one entry for each database.

It is off until somebody fills it in. The collector refuses a superuser, sets its sessions to read
only, and asks for four numbers. The password and the address are in no event, queue or log.

## Considered options

- **`pg_monitor` or `pg_read_all_stats`.** More exact, because it tells clients from parallel
  workers. It also shows the text of every running query, which can hold customer data.
- **Reading the log of the database.** It is the only place that lists refused connections. The text
  of a log stays closed ([ADR 4](0004-codes-from-logs.md)).
- **A role without rights, optional (chosen).**

## Consequences

- Who takes over the collector can sign in to these databases as that role. It sees what every role
  may see: names of databases and roles, and tables that somebody opened to `PUBLIC`.
- PostgreSQL counts refused connections nowhere. The collector knows of one refusal: its own. When it
  gets in, the number of refusals is unknown, and R1 says so instead of claiming none.
- Workers of parallel queries are counted as connections, although they have a limit of their own.
