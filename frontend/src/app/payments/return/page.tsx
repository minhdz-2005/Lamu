import { Suspense } from "react";
import { PaymentReturnPage } from "@/features/payment-return/PaymentReturnPage";

export default function PaymentReturnRoute() {
  return (
    <Suspense>
      <PaymentReturnPage />
    </Suspense>
  );
}
