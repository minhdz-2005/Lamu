import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/client";

export function createPaymentDatabase(url: string) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      connectionTimeoutMillis: 2000,
      query_timeout: 3000,
    }),
  });
}

export type PaymentDatabase = ReturnType<typeof createPaymentDatabase>;
