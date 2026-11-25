import "reflect-metadata";

import { AmuxClaudeClient } from "@fashion/ai";
import { prisma } from "@fashion/db";
import { APP_GUARD, Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import { CollectionsController } from "../../src/modules/collections/collections.controller";
import {
  COLLECTIONS_DB,
  CollectionsService,
  DNA_EXTRACTOR,
} from "../../src/modules/collections/collections.service";
import { AmuxClaudeDnaExtractor } from "../../src/modules/collections/dna-extractor";
import { ProjectAccessPolicy, STUDIO_DB } from "../../src/modules/studio/project-access.policy";
import { AuthGuard } from "../../src/modules/auth/auth.guard";
import { AuthService } from "../../src/modules/auth/auth.service";
import { SupabaseAuthGateway } from "../../src/modules/auth/supabase-auth.gateway";
import { GenerationService } from "../../src/modules/generation/generation.service";
import { S3FileStorage } from "../../src/modules/files/storage.service";
import { AMUX_CLAUDE_CLIENT } from "../../src/modules/ai/ai.tokens";
import { RATE_LIMIT_STORE, RateLimitGuard } from "../../src/security/rate-limit.guard";

type RequestMessage = {
  readonly action: "close";
};

const instance = process.env.COLLECTION_FIXTURE_INSTANCE?.trim();
const modelUrl = process.env.COLLECTION_FIXTURE_MODEL_URL?.trim();
const authToken = process.env.COLLECTION_FIXTURE_AUTH_TOKEN?.trim();
const authUserId = process.env.COLLECTION_FIXTURE_AUTH_USER_ID?.trim();
const email = process.env.COLLECTION_FIXTURE_EMAIL?.trim();

if (!instance || !modelUrl || !authToken || !authUserId || !email) {
  throw new Error("缺少系列提取隔离夹具参数");
}

async function main(): Promise<void> {
const module = await Test.createTestingModule({
  controllers: [CollectionsController],
  providers: [
    CollectionsService,
    ProjectAccessPolicy,
    AmuxClaudeDnaExtractor,
    AuthGuard,
    RateLimitGuard,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: AuthService, useClass: AuthService },
    {
      provide: SupabaseAuthGateway,
      useValue: {
        verifyAccessToken: async (token: string) => {
          if (token !== authToken) throw new Error("夹具凭证无效");
          return { id: authUserId, email, user_metadata: {} };
        },
      },
    },
    {
      provide: AMUX_CLAUDE_CLIENT,
      useValue: new AmuxClaudeClient(
        {
          apiKey: () => "fixture-key",
          baseUrl: modelUrl,
          model: "fixture-model",
          timeoutMs: 30_000,
        },
        async (url, request) => {
          const response = await fetch(url, {
            body: JSON.stringify(request.body),
            headers: {
              "Content-Type": "application/json",
              "x-fixture-instance": instance,
            },
            method: "POST",
          });
          if (!response.ok) throw new Error(`夹具模型返回 ${response.status}`);
          return response.json();
        },
      ),
    },
    { provide: COLLECTIONS_DB, useValue: prisma },
    { provide: STUDIO_DB, useValue: prisma },
    { provide: DNA_EXTRACTOR, useExisting: AmuxClaudeDnaExtractor },
    { provide: GenerationService, useValue: {} },
    { provide: S3FileStorage, useValue: {} },
    { provide: Reflector, useValue: new Reflector() },
    { provide: RATE_LIMIT_STORE, useValue: { consume: async () => ({ count: 1, retryAfterSeconds: 1 }) } },
  ],
}).compile();

const app = module.createNestApplication({ logger: ["error"] });
app.use(cookieParser());
app.useGlobalFilters({
  catch(exception: unknown, host: import("@nestjs/common").ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{ status: (code: number) => { json: (body: unknown) => void } }>();
    const detail = exception instanceof Error ? `${exception.name}: ${exception.message}\n${exception.stack ?? ""}` : String(exception);
    process.stderr.write(`[collection-fixture] ${detail}\n`);
    response.status(500).json({ statusCode: 500, message: detail });
  },
} as import("@nestjs/common").ExceptionFilter);
await app.init();
await app.listen(0, "127.0.0.1");
const address = app.getHttpServer().address();
if (!address || typeof address === "string") throw new Error("系列提取夹具未取得端口");

process.send?.({ type: "ready", pid: process.pid, port: address.port });

async function close(): Promise<void> {
  await app.close();
  await prisma.$disconnect();
}

process.on("message", (message: RequestMessage) => {
  if (message.action !== "close") return;
  void close().finally(() => process.exit(0));
});
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
