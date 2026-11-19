-- Asset library for admin (Library) and users (My Assets) with folders, replacing the admin-only
-- 2D picture table. Existing pictures keep their ids, so project documents that use them do not change.

-- CreateEnum
CREATE TYPE "AssetSpace" AS ENUM ('STUDIO_2D', 'STUDIO_3D', 'AUDIO');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('IMAGE', 'AUDIO', 'VIDEO');

-- CreateEnum
CREATE TYPE "AssetImageRole" AS ENUM ('BACKGROUND', 'PROP');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateTable
CREATE TABLE "AssetFolder" (
    "id" TEXT NOT NULL,
    "ownerId" INTEGER,
    "space" "AssetSpace" NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssetFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "ownerId" INTEGER,
    "space" "AssetSpace" NOT NULL,
    "folderId" TEXT,
    "kind" "AssetKind" NOT NULL,
    "imageRole" "AssetImageRole",
    "name" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "AssetStatus" NOT NULL DEFAULT 'DRAFT',
    "fileLocation" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "durationMs" INTEGER,
    "createdById" INTEGER,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssetFolder_ownerId_space_parentId_sortOrder_idx" ON "AssetFolder"("ownerId", "space", "parentId", "sortOrder");

-- Sibling folder names are unique without case, top level and Library folders included (Prisma cannot express this).
CREATE UNIQUE INDEX "AssetFolder_sibling_name_key" ON "AssetFolder"(COALESCE("ownerId", 0), "space", COALESCE("parentId", ''), lower("name"));

-- CreateIndex
CREATE INDEX "Asset_ownerId_space_deletedAt_status_idx" ON "Asset"("ownerId", "space", "deletedAt", "status");

-- CreateIndex
CREATE INDEX "Asset_folderId_idx" ON "Asset"("folderId");

-- AddForeignKey
ALTER TABLE "AssetFolder" ADD CONSTRAINT "AssetFolder_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetFolder" ADD CONSTRAINT "AssetFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "AssetFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "AssetFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Starting folders of the 2D Library, then one child folder per old picture category.
INSERT INTO "AssetFolder" ("id", "space", "name", "sortOrder", "updatedAt")
VALUES (gen_random_uuid()::text, 'STUDIO_2D', 'Backgrounds', 0, CURRENT_TIMESTAMP),
       (gen_random_uuid()::text, 'STUDIO_2D', 'Props', 1, CURRENT_TIMESTAMP);

INSERT INTO "AssetFolder" ("id", "space", "parentId", "name", "updatedAt")
SELECT gen_random_uuid()::text, 'STUDIO_2D', root."id", grouped."category", CURRENT_TIMESTAMP
FROM (
    SELECT DISTINCT ON ("type", lower(btrim("category"))) "type", btrim("category") AS "category"
    FROM "Asset2d"
    WHERE "category" IS NOT NULL AND btrim("category") <> ''
    ORDER BY "type", lower(btrim("category")), btrim("category")
) AS grouped
JOIN "AssetFolder" AS root
  ON root."ownerId" IS NULL AND root."parentId" IS NULL AND root."space" = 'STUDIO_2D'
 AND root."name" = CASE grouped."type" WHEN 'BACKGROUND' THEN 'Backgrounds' ELSE 'Props' END;

-- Every old picture moves into the admin 2D Library with its id, file and status.
INSERT INTO "Asset" (
    "id", "space", "folderId", "kind", "imageRole", "name", "tags", "status", "fileLocation", "fileSize",
    "fileSha256", "contentType", "originalName", "width", "height", "createdById", "createdAt", "updatedAt",
    "publishedAt"
)
SELECT p."id", 'STUDIO_2D', COALESCE(child."id", root."id"), 'IMAGE', p."type"::text::"AssetImageRole", p."name",
       COALESCE(p."tags", ARRAY[]::TEXT[]), p."status"::text::"AssetStatus", p."fileLocation", p."fileSize",
       p."fileSha256", p."contentType", p."originalName", p."width", p."height", p."createdById", p."createdAt",
       p."updatedAt", p."publishedAt"
FROM "Asset2d" AS p
JOIN "AssetFolder" AS root
  ON root."ownerId" IS NULL AND root."parentId" IS NULL AND root."space" = 'STUDIO_2D'
 AND root."name" = CASE p."type" WHEN 'BACKGROUND' THEN 'Backgrounds' ELSE 'Props' END
LEFT JOIN "AssetFolder" AS child
  ON child."parentId" = root."id" AND lower(child."name") = lower(btrim(p."category"));

-- DropTable
DROP TABLE "Asset2d";

-- DropEnum
DROP TYPE "Asset2dType";

-- DropEnum
DROP TYPE "Asset2dStatus";
