import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/client";

export function createPaymentDatabase(url: string) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      connectionTimeoutMillis: 2000,
      // The server must cancel first: a client-only timeout abandons a backend
      // that can still acquire the event lock and sit idle in transaction.
      statement_timeout: 2500,
      query_timeout: 3000,
    }),
  });
}

export type PaymentDatabase = ReturnType<typeof createPaymentDatabase>;
