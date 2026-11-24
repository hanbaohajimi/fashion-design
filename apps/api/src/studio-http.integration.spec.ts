import "reflect-metadata";
import { prisma } from "@fashion/db";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { AppModule } from "./app.module";
import { AI_PROVIDERS, AMUX_CLAUDE_CLIENT } from "./modules/ai/ai.tokens";
import { AuthService } from "./modules/auth/auth.service";
import { UploadsCleanupService } from "./modules/files/uploads-cleanup.service";

describe("单人工作区 HTTP", () => {
  it("移除旧路由，保留项目权限、画布、素材来源和系列位置", async () => {
    const owner = await prisma.user.create({
      data: {
        email: `solo-owner-${randomUUID()}@example.com`,
        ownedWorkspaces: { create: { name: "单人工作区", projects: { create: { name: "历史项目" } } } },
      },
      include: { ownedWorkspaces: { include: { projects: true } } },
    });
    const workspace = owner.ownedWorkspaces[0];
    const project = workspace?.projects[0];
    if (!workspace || !project) throw new Error("项目夹具初始化失败");
    const member = await prisma.user.create({
      data: { email: `solo-former-member-${randomUUID()}@example.com` },
    });
    let app: INestApplication | undefined;
    const model = { generateJson: vi.fn().mockRejectedValue(new Error("本测试使用真实数据和模拟模型")) };
    const origin = process.env.APP_ORIGIN ?? "http://localhost:3000";
    try {
      const assetId = randomUUID();
      await prisma.designAsset.create({
        data: { id: assetId, rootAssetId: assetId, projectId: project.id, operation: "IMPORTED", url: "s3://tests/solo/source.png" },
      });
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(AuthService)
        .useValue({
          authenticate: async (token: string) => {
            const user = token === "owner-test" ? owner : member;
            return { userId: user.id, authUserId: user.id, email: user.email };
          },
        })
        .overrideProvider(AI_PROVIDERS).useValue([])
        .overrideProvider(AMUX_CLAUDE_CLIENT).useValue(model)
        .compile();
      vi.spyOn(module.get(UploadsCleanupService), "onModuleInit").mockImplementation(() => undefined);
      app = module.createNestApplication();
      app.use(cookieParser());
      await app.init();

      const http = request(app.getHttpServer());
      const base = `/projects/${project.id}`;
      const ownerCookie = "fashion_access_token=owner-test";
      const memberCookie = "fashion_access_token=member-test";
      await http.get("/health").expect(200);
      await http.get(base).expect(401);
      const ownerList = await http.get("/projects").set("Cookie", ownerCookie).expect(200);
      expect(ownerList.body.items.map((item: { id: string }) => item.id)).toContain(project.id);
      const memberList = await http.get("/projects").set("Cookie", memberCookie).expect(200);
      expect(memberList.body.items).toEqual([]);
      for (const path of [base, `${base}/canvas`, `${base}/studio`, `${base}/generated-files`, `/design-assets/${assetId}/content`]) {
        await http.get(path).set("Cookie", memberCookie).expect(403);
      }
      const forbidden = await http.patch(base).set("Cookie", memberCookie).set("Origin", origin).send({ name: "外部改名" });
      expect(forbidden.status, JSON.stringify(forbidden.body)).toBe(403);
      await http.patch(base).set("Cookie", ownerCookie).set("Origin", origin).send({ name: "个人设计" }).expect(200);
      const renamed = await http.get(base).set("Cookie", ownerCookie).expect(200);
      expect(renamed.body.name).toBe("个人设计");
      const summary = await http.get(`${base}/studio`).set("Cookie", ownerCookie).expect(200);
      expect(summary.body).toMatchObject({
        capabilities: { edit: true },
        assets: [{ id: assetId }],
      });
      await http.get(`/design-assets/${assetId}/content`).set("Cookie", ownerCookie).expect(307);
      await http.get(`${base}/generated-files`).set("Cookie", ownerCookie).expect(200);
      await http.get(`${base}/tasks`).set("Cookie", ownerCookie).expect(404);
      await http.get(`${base}/tasks/activity`).set("Cookie", ownerCookie).expect(404);

      const conversations = `${base}/agent-conversations`;
      const chat = await http.post(conversations).set("Cookie", ownerCookie).set("Origin", origin)
        .send({ title: "当前设计对话" }).expect(201);
      const chatPath = `/agent-conversations/${chat.body.id}`;
      await http.get(`${chatPath}/messages`).set("Cookie", ownerCookie).expect(200);
      await http.get(`${chatPath}/plans`).set("Cookie", ownerCookie).expect(404);
      await http.get("/agent-runs/retired-run").set("Cookie", ownerCookie).expect(404);
      await http.post(conversations).set("Cookie", ownerCookie).set("Origin", origin)
        .send({ title: "旧会话", mode: "legacy" }).expect(400);

      const skills = `${base}/assistant-skills`;
      const personalSkill = { name: "核对袖口", prompt: "请复核袖口尺寸" };
      const saveSkill = (body: object, key: string) => http.post(skills).set("Cookie", ownerCookie)
        .set("Origin", origin).set("Idempotency-Key", key).send(body);
      const key = randomUUID();
      const skill = await saveSkill(personalSkill, key).expect(201);
      expect((await saveSkill(personalSkill, key).expect(201)).body.id).toBe(skill.body.id);
      await saveSkill({ ...personalSkill, scope: "WORKSPACE" }, randomUUID()).expect(400);
      const listed = await http.get(skills).set("Cookie", ownerCookie).expect(200);
      expect(listed.body).toEqual([expect.objectContaining({ ...personalSkill, id: skill.body.id, scope: "PERSONAL" })]);
      await http.get(skills).set("Cookie", memberCookie).expect(403);
      await http.delete(`${skills}/${skill.body.id}`).set("Cookie", ownerCookie).set("Origin", origin).expect(200);

      for (const path of [`${base}/board`, `${base}/experiments`, "/image-shares/retired", "/studio-shares/retired"]) {
        await http.get(path).set("Cookie", ownerCookie).expect(404);
      }
      for (const path of [`${base}/studio/members`, `${base}/studio/shares`, `${base}/experiments`,
        `${base}/studio/reviews/retired/acknowledge`, `${base}/board-elements/retired/infer`,
        `${base}/workflow/nodes/retired/infer-role`, `/design-assets/${assetId}/shares`]) {
        await http.post(path).set("Cookie", ownerCookie).set("Origin", origin).send({}).expect(404);
      }
      const assets = await http.get("/assets").set("Cookie", ownerCookie).expect(200);
      expect(assets.body.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ resourceId: assetId, sourceHref: `/${project.id}?assetId=${assetId}` }),
      ]));
      await http.post(`/design-assets/${assetId}/text-regions`).set("Cookie", ownerCookie).set("Origin", origin)
        .send({}).expect("Cache-Control", "private, no-store").expect(410);
      await http.post(`${base}/studio/documents`).set("Cookie", ownerCookie).set("Origin", origin)
        .send({ type: "TECH_PACK", requestKey: randomUUID(), payload: {} }).expect(400);
      await http.post("/exports").set("Cookie", ownerCookie).set("Origin", origin)
        .send({ sourceType: "presentation_set", studioRevisionId: "retired", format: "pdf" }).expect(400);
      await http.post(`${base}/canvas/initialize`).set("Cookie", ownerCookie).set("Origin", origin).expect(201);
      for (const [title, parameters] of [
        ["变体 服装", { taskType: "i2i", prompt: "调整领型\n保持不变：面料" }],
        ["修改图片文字", { taskType: "inpaint", textEdits: [] }],
      ] as const) {
        await http.post(`${base}/canvas/commands`).set("Cookie", ownerCookie).set("Origin", origin)
          .send({ type: "run_tool", mutationId: randomUUID(), toolKey: "edit_design", title, parameters, inputs: [] }).expect(410);
      }
      expect(await prisma.generationTask.count({ where: { projectId: project.id } })).toBe(0);
      expect(model.generateJson).not.toHaveBeenCalled();

      const collection = await prisma.collection.create({
        data: { projectId: project.id, heroAssetId: assetId, name: "春夏通勤" },
      });
      const save = (body: object) => http.post(`${base}/studio/documents`)
        .set("Cookie", ownerCookie).set("Origin", origin).send(body);
      const slotRequest = {
        type: "COLLECTION_SLOT",
        requestKey: randomUUID(),
        payload: { collectionId: collection.id, name: "主推位", category: "轻薄外套" },
      };
      const slot = await save(slotRequest).expect(201);
      expect(slot.body).toMatchObject({ version: 1, currentRevision: { payload: slotRequest.payload } });
      expect((await save(slotRequest).expect(201)).body).toEqual(slot.body);
      await save({
        ...slotRequest,
        requestKey: randomUUID(),
        documentId: slot.body.id,
        expectedVersion: 2,
      }).expect(409);
      await save({
        ...slotRequest,
        requestKey: randomUUID(),
        payload: { ...slotRequest.payload, status: "DONE" },
      }).expect(400);
      expect(await prisma.studioDocument.count({ where: { documentId: slot.body.id } })).toBe(1);
    } finally {
      await app?.close();
      await prisma.auditLog.deleteMany({ where: { userId: { in: [owner.id, member.id] } } });
      await prisma.studioDocument.deleteMany({ where: { projectId: project.id, type: "COLLECTION_SLOT" } });
      await prisma.collection.deleteMany({ where: { projectId: project.id } });
      await prisma.project.delete({ where: { id: project.id } });
      await prisma.user.deleteMany({ where: { id: { in: [owner.id, member.id] } } });
    }
  }, 60_000);
});
