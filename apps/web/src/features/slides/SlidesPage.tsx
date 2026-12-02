import { ArrowLeft, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { APP_ROUTES } from "../../app/navigation";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { DeckPreview } from "./DeckPreview";
import { OutlineWorkflow } from "./OutlineWorkflow";
import { sampleDeck } from "./sample-deck";

export function SlidesPage() {
  const [showWorkflow, setShowWorkflow] = useState(false);
  const [exampleDeck, setExampleDeck] = useState(sampleDeck);

  return (
    <div>
      <PageHeader
        title="Modular Slide Deck Generator"
        description={
          showWorkflow
            ? "Draft an outline and revise a teaching deck using synthetic sources."
            : "Preview, edit, and try simulated regeneration on the sample deck."
        }
        badge={showWorkflow ? undefined : <Badge variant="primary">Sample deck</Badge>}
        action={
          <div className="flex flex-wrap gap-2">
            <Link
              to={APP_ROUTES.dashboard}
              className="inline-flex items-center gap-2 rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
              Back to Dashboard
            </Link>
            <Button
              variant={showWorkflow ? "secondary" : "primary"}
              onClick={() => setShowWorkflow(!showWorkflow)}
            >
              {!showWorkflow && <Plus aria-hidden="true" className="size-4" />}
              {showWorkflow ? "View sample deck" : "Create a deck"}
            </Button>
          </div>
        }
      />

      <div hidden={showWorkflow}>
        <DeckPreview deck={exampleDeck} onDeckChange={setExampleDeck} />
      </div>
      <div hidden={!showWorkflow}>
        <OutlineWorkflow active={showWorkflow} />
      </div>
    </div>
  );
}
