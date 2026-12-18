/**
 * Dynamic Urbis suggestion chips — pure builder, no I/O.
 *
 * Chips are generated from THIS workspace's real data (top open deal,
 * overdue invoices, hot leads, most recent lead, a product, an existing
 * page, the workspace name), never from hardcoded example entities.
 * The server action in src/app/dashboard/urbis-actions.ts fetches the
 * context org-scoped; this module only turns context into chips, so it
 * is unit-testable with plain objects and safe to import client-side.
 *
 * Every chip prompt is phrased so parsePrompt() in ./parser.ts handles
 * it: creates without a name land in the clarify flow ("what name?"),
 * a deal move quotes the title so the target parses cleanly, and form
 * prompts say "Create form for …" (the word "enquiry" alone would be
 * read as a lead).
 */
export interface UrbisChip {
  /** What the user sees on the chip. */
  label: string;
  /** What is sent to Urbis when the chip is tapped. */
  prompt: string;
}

export interface UrbisTopDeal {
  title: string;
  stage: string;
}

export interface UrbisChipContext {
  /** Workspace / organisation name, used for page & form creation. */
  orgName?: string | null;
  /** Highest-value open deal, if any. */
  topDeal?: UrbisTopDeal | null;
  /** This workspace's deal stage names in pipeline order. */
  stageOrder?: string[];
  overdueInvoiceCount?: number;
  hotLeadCount?: number;
  /** Full name of the most recently added lead. */
  recentLeadName?: string | null;
  /** Name of a (recent) product, if the workspace has one. */
  productName?: string | null;
  /** Title of an existing page, if the workspace has one. */
  pageTitle?: string | null;
  /**
   * Record counts (or at-least-1 markers) used only to tell a brand-new
   * empty workspace apart from one that merely has no open signals.
   */
  counts?: {
    leads?: number;
    deals?: number;
    invoices?: number;
    products?: number;
    pages?: number;
  };
}

/** Default pipeline stages, mirroring the seeded Sales pipeline. */
export const URBIS_DEFAULT_STAGE_ORDER = [
  "Qualification",
  "Discovery",
  "Proposal",
  "Negotiation",
  "Closed Won",
  "Closed Lost",
];

/**
 * Stages parsePrompt() recognises in a "move … to <stage>" command.
 * A workspace may rename stages; moving to a name the parser does not
 * know would silently drop the stage, so those deals get a "show" chip
 * instead of a "move" chip.
 */
const PARSER_KNOWN_STAGES = new Set(
  [
    "Qualification",
    "Discovery",
    "Needs Analysis",
    "Proposal",
    "Negotiation",
    "Closed Won",
    "Closed Lost",
  ].map((s) => s.toLowerCase()),
);

function clean(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/["“”]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** Next stage after `stage` in the workspace's order, or null. */
export function nextUrbisStage(
  stage: string | null | undefined,
  stageOrder?: string[],
): string | null {
  const order = (stageOrder ?? []).map(clean).filter(Boolean);
  const stages = order.length >= 2 ? [...new Set(order)] : URBIS_DEFAULT_STAGE_ORDER;
  const idx = stages.findIndex(
    (s) => s.toLowerCase() === clean(stage).toLowerCase(),
  );
  if (idx < 0 || idx + 1 >= stages.length) return null;
  return stages[idx + 1];
}

function isClosedStage(stage: string): boolean {
  return /\b(closed|won|lost)\b/i.test(stage);
}

function pageChip(orgName: string): UrbisChip {
  const prompt = orgName
    ? `Create a page for ${orgName} with services and prices`
    : "Create a page for my business with services and prices";
  return { label: prompt, prompt };
}

function formChip(orgName: string): UrbisChip {
  const prompt = orgName
    ? `Create form for ${orgName} enquiries`
    : "Create form named Enquiry";
  return { label: "Create an enquiry form", prompt };
}

/**
 * Build suggestion chips for one workspace. Two workspaces with
 * different data get different chips; an empty workspace gets setup
 * chips that start the clarify flow instead of inventing names.
 */
export function buildUrbisChips(
  ctx: UrbisChipContext = {},
  limit = 8,
): UrbisChip[] {
  const orgName = clean(ctx.orgName);
  const recentLeadName = clean(ctx.recentLeadName);
  const productName = clean(ctx.productName);
  const pageTitle = clean(ctx.pageTitle);
  const topDeal =
    ctx.topDeal && clean(ctx.topDeal.title)
      ? { title: clean(ctx.topDeal.title), stage: clean(ctx.topDeal.stage) }
      : null;
  const overdue = Math.max(0, Math.floor(ctx.overdueInvoiceCount ?? 0));
  const hot = Math.max(0, Math.floor(ctx.hotLeadCount ?? 0));

  const chips: UrbisChip[] = [];
  const seen = new Set<string>();
  const push = (chip: UrbisChip) => {
    const key = chip.prompt.toLowerCase();
    if (chip.label && chip.prompt && !seen.has(key)) {
      seen.add(key);
      chips.push(chip);
    }
  };

  const countsTotal = Object.values(ctx.counts ?? {}).reduce(
    (sum, n) => sum + Math.max(0, n ?? 0),
    0,
  );
  const hasData = Boolean(
    topDeal || recentLeadName || productName || pageTitle || overdue || hot,
  );

  if (!hasData && countsTotal === 0) {
    // Brand-new workspace: setup chips. Name-less creates open the
    // clarify flow, so nothing is ever created with a made-up name.
    push({ label: "Create your first lead", prompt: "Create lead" });
    push(pageChip(orgName));
    push(formChip(orgName));
    push({ label: "Create your first deal", prompt: "Create deal" });
    push({ label: "Show overdue invoices", prompt: "Show overdue invoices" });
    push({ label: "Create your first product", prompt: "Create product" });
    return chips.slice(0, limit);
  }

  if (overdue > 0) {
    push({
      label: `${overdue} overdue invoice${overdue === 1 ? "" : "s"} — review collections`,
      prompt: "Show overdue invoices",
    });
  }

  if (topDeal) {
    const next = nextUrbisStage(topDeal.stage, ctx.stageOrder);
    if (next && !isClosedStage(next) && PARSER_KNOWN_STAGES.has(next.toLowerCase())) {
      push({
        label: `Move ${topDeal.title} to ${next}`,
        prompt: `Move deal "${topDeal.title}" to ${next}`,
      });
    } else {
      push({
        label: topDeal.stage
          ? `Show deal ${topDeal.title} (${topDeal.stage})`
          : `Show deal ${topDeal.title}`,
        prompt: `Show deal ${topDeal.title}`,
      });
    }
  }

  if (hot > 0) {
    push({
      label: `${hot} hot lead${hot === 1 ? "" : "s"} waiting — show them`,
      prompt: "How many hot leads?",
    });
  }

  if (recentLeadName) {
    push({
      label: `Follow up with ${recentLeadName} tomorrow`,
      prompt: `Remind me to call ${recentLeadName} tomorrow`,
    });
  }

  if (productName) {
    push({
      label: `Create an enquiry form for ${productName}`,
      prompt: `Create form for ${productName} enquiries`,
    });
  }

  if (pageTitle) {
    push({
      label: `Create an offers page like "${pageTitle}"`,
      prompt: orgName
        ? `Create a page for ${orgName} offers`
        : `Create a page for ${pageTitle} offers`,
    });
  }

  // Fill remaining slots with the setup steps this workspace has not
  // done yet, so the panel always offers a useful next action.
  if (!pageTitle) push(pageChip(orgName));
  if (!recentLeadName) {
    push({
      label: ctx.counts?.leads ? "Create a lead" : "Create your first lead",
      prompt: "Create lead",
    });
  }
  if (!topDeal) {
    push({
      label: ctx.counts?.deals ? "Create a deal" : "Create your first deal",
      prompt: "Create deal",
    });
  }
  if (!productName) {
    push({
      label: ctx.counts?.products ? "Create a product" : "Create your first product",
      prompt: "Create product",
    });
    push(formChip(orgName));
  }
  if (overdue === 0) {
    push({ label: "Show overdue invoices", prompt: "Show overdue invoices" });
  }

  return chips.slice(0, limit);
}
