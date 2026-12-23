"use client";

import { Page } from "@/components/shell/Page";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/Misc";
import { IconRefresh } from "@/components/ui/icons";

/** A page that can't be drawn leaves the rest of the app in reach. */
export default function PageFailed() {
  return (
    <Page>
      <EmptyState
        emoji="🧩"
        title="This page couldn’t be shown"
        message="Reload to try again. The other pages should still work."
        action={
          <Button icon={<IconRefresh className="h-4 w-4" />} onClick={() => window.location.reload()}>
            Reload
          </Button>
        }
      />
    </Page>
  );
}
