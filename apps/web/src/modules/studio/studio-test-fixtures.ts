import type {
  StudioSummary,
} from "@fashion/shared";

export function studioFixture(
  overrides: Partial<StudioSummary> = {},
): StudioSummary {
  return {
    capabilities: { edit: true },
    slots: [],
    samples: [],
    comments: [],
    patterns: [],
    collections: [],
    assets: [
      { id: "asset-front", url: "/images/front.png", thumbnailUrl: null },
      { id: "asset-back", url: "/images/back.png", thumbnailUrl: null },
      { id: "asset-detail", url: "/images/detail.png", thumbnailUrl: null },
    ],
    ...overrides,
  };
}
