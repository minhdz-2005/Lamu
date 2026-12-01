import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Generation needs no connection; deploy requires an explicit process environment.
  datasource: { url: process.env.DATABASE_URL },
});
