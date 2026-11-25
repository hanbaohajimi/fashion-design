import { Prisma } from "@fashion/db";

// Dispatch and fact consumers claim from the same table. Their filters must stay disjoint.
export const taskDispatchEventTypes: Prisma.Sql = Prisma.sql`'generation.dispatch', 'export.dispatch', 'export.cleanup', 'collection.similarity.dispatch'`;
