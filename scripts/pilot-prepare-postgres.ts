import postgres from "postgres";

const admin = process.env.PILOT_ADMIN_URL;
const name = process.env.PILOT_DATABASE_NAME;
if (!admin || !name || !/^supson_pilot_[0-9]+$/.test(name)) throw new Error("Disposable pilot DB name is required");
const url = new URL(admin);
if (url.hostname !== "127.0.0.1" || url.username !== "pilot_admin" || url.pathname !== "/postgres") throw new Error("Expected isolated loopback pilot cluster");
const server = postgres(admin);
try {
  await server`create database ${server(name)}`;
  await server`create role pilot_runtime login nosuperuser nobypassrls`;
  await server`grant connect on database ${server(name)} to pilot_runtime`;
} finally {
  await server.end();
}
url.pathname = `/${name}`;
const db = postgres(url.href);
try {
  await db`grant usage on schema public to pilot_runtime`;
  await db`alter default privileges in schema public grant select, insert, update, delete on tables to pilot_runtime`;
  await db`alter default privileges in schema public grant usage, select on sequences to pilot_runtime`;
} finally {
  await db.end();
}
