export interface CollectionDirectoryItem {
  id: string;
  name: string;
  heroAssetId: string;
  previewUrl: string;
  garmentTypeLabel: string | null;
  lookCount: number | null;
  updatedAt: string;
}

export interface CollectionDirectoryPage {
  items: CollectionDirectoryItem[];
  nextCursor: string | null;
}
