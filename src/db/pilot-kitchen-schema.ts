import { foreignKey, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { catalogCategories, employeeLocations, employees, kitchenStations, locations, organizations } from "./schema";

export const kitchenCategoryRoutes = pgTable("kitchen_category_routes", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  locationId: uuid("location_id").notNull(),
  categoryId: uuid("category_id").notNull(),
  stationId: uuid("station_id").notNull()
}, (t) => [
  primaryKey({ columns: [t.organizationId, t.locationId, t.categoryId] }),
  foreignKey({ name: "kitchen_category_routes_location_fk", columns: [t.organizationId, t.locationId], foreignColumns: [locations.organizationId, locations.id] }).onDelete("cascade"),
  foreignKey({ name: "kitchen_category_routes_category_fk", columns: [t.organizationId, t.categoryId], foreignColumns: [catalogCategories.organizationId, catalogCategories.id] }).onDelete("cascade"),
  foreignKey({ name: "kitchen_category_routes_station_fk", columns: [t.organizationId, t.locationId, t.stationId], foreignColumns: [kitchenStations.organizationId, kitchenStations.locationId, kitchenStations.id] }).onDelete("cascade")
]);

export const employeeKitchenStations = pgTable("employee_kitchen_stations", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  employeeId: uuid("employee_id").notNull(),
  locationId: uuid("location_id").notNull(),
  stationId: uuid("station_id").notNull()
}, (t) => [
  primaryKey({ columns: [t.organizationId, t.employeeId, t.stationId] }),
  foreignKey({ name: "employee_kitchen_stations_employee_fk", columns: [t.organizationId, t.employeeId], foreignColumns: [employees.organizationId, employees.id] }).onDelete("cascade"),
  foreignKey({ name: "employee_kitchen_stations_location_fk", columns: [t.employeeId, t.locationId], foreignColumns: [employeeLocations.employeeId, employeeLocations.locationId] }).onDelete("cascade"),
  foreignKey({ name: "employee_kitchen_stations_station_fk", columns: [t.organizationId, t.locationId, t.stationId], foreignColumns: [kitchenStations.organizationId, kitchenStations.locationId, kitchenStations.id] }).onDelete("cascade")
]);

export const receiptPrinters = pgTable("receipt_printers", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  locationId: uuid("location_id").notNull(),
  employeeId: uuid("employee_id").notNull()
}, (t) => [
  primaryKey({ columns: [t.organizationId, t.locationId] }),
  foreignKey({ name: "receipt_printers_location_fk", columns: [t.organizationId, t.locationId], foreignColumns: [locations.organizationId, locations.id] }).onDelete("cascade"),
  foreignKey({ name: "receipt_printers_employee_fk", columns: [t.organizationId, t.employeeId], foreignColumns: [employees.organizationId, employees.id] }).onDelete("cascade"),
  foreignKey({ name: "receipt_printers_assignment_fk", columns: [t.employeeId, t.locationId], foreignColumns: [employeeLocations.employeeId, employeeLocations.locationId] }).onDelete("cascade")
]);
