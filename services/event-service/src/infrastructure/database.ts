import { PrismaClient, type Prisma } from "../generated/client";
import { PrismaPg } from "@prisma/adapter-pg";

// Event Service connects only to event_db (Database per Service). Other
// services' data is reached through their APIs or messages, never SQL.
export const DATABASE = Symbol("DATABASE");

export function createDatabase(url: string) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      connectionTimeoutMillis: 2000,
      query_timeout: 3000,
    }),
  });
}

export type Database = ReturnType<typeof createDatabase>;
export type Transaction = Prisma.TransactionClient;
