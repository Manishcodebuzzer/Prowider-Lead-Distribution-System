import type { Metadata } from "next";

import { ServiceEnquiryForm } from "@/components/forms/service-enquiry-form";
import { Badge } from "@/components/ui/badge";

export const metadata: Metadata = {
  title: "Request a Service",
  description:
    "Submit a customer enquiry to get automatically matched with eligible service providers.",
};

export default function RequestServicePage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
      <div className="mb-8 space-y-3">
        <Badge variant="secondary">Customer Enquiry</Badge>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          Request a Service
        </h1>
        <p className="text-base text-muted-foreground">
          Tell us what you need and our automatic distribution engine will route
          your enquiry to available providers based on service rules and monthly
          quotas.
        </p>
      </div>

      <ServiceEnquiryForm />
    </div>
  );
}
