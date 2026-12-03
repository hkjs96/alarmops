// `npm run test:sql` runs against a REAL Postgres. Without a database URL it must fail, not skip.
if (!process.env.TEST_DATABASE_URL) {
  console.error('TEST_DATABASE_URL is not set. test:sql needs a throw-away Postgres superuser URL on localhost, e.g.\n  TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm run test:sql -w @alarmops/monitor');
  process.exit(1);
}
