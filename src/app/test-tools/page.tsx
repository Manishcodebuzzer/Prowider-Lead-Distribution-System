import type { Metadata } from "next";

import { TestingPanel } from "@/components/testing/testing-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  getTestToolsSecret,
  isTestToolsEnabled,
} from "@/lib/validations/env";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Testing Panel",
  description:
    "Secret-protected operational testing panel for concurrent lead bursts, webhook simulations, and inspection.",
};

export default function TestToolsPage() {
  const enabled = isTestToolsEnabled();
  const configured = Boolean(getTestToolsSecret());

  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
      <div className="mb-8 space-y-3">
        <Badge variant="secondary">Protected Operations</Badge>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          Testing Panel
        </h1>
        <p className="max-w-2xl text-base text-muted-foreground">
          Run concurrent synthetic lead bursts, simulate signed payment
          webhooks, inspect quotas and rotation state, retry failed allocations,
          and safely clean up synthetic test data.
        </p>
      </div>

      {!enabled ? (
        <Alert variant="warning">
          <AlertTitle>Testing Panel Disabled</AlertTitle>
          <AlertDescription>
            Test tools are disabled in production by default. Set{" "}
            <code>ALLOW_TEST_TOOLS=true</code> along with a valid{" "}
            <code>TEST_TOOLS_SECRET</code> and isolated{" "}
            <code>TEST_DATABASE_URL</code> configuration to enable this panel.
          </AlertDescription>
        </Alert>
      ) : !configured ? (
        <Alert variant="destructive">
          <AlertTitle>Authentication Not Configured</AlertTitle>
          <AlertDescription>
            Set a server-side <code>TEST_TOOLS_SECRET</code> (at least 16
            characters) in your environment to unlock this panel. Access fails
            closed while unconfigured.
          </AlertDescription>
        </Alert>
      ) : (
        <TestingPanel />
      )}
    </div>
  );
}
