-- CreateEnum
CREATE TYPE "Asset3dType" AS ENUM ('CHARACTER', 'ANIMATION', 'PROP', 'ENVIRONMENT');

-- CreateEnum
CREATE TYPE "Asset3dStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateTable
CREATE TABLE "Asset3d" (
    "id" TEXT NOT NULL,
    "type" "Asset3dType" NOT NULL,
    "slug" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "tags" TEXT[],
    "placement" TEXT,
    "status" "Asset3dStatus" NOT NULL DEFAULT 'DRAFT',
    "fileLocation" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "thumbnailLocation" TEXT,
    "metadata" JSONB NOT NULL,
    "createdById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Asset3d_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Asset3d_type_status_idx" ON "Asset3d"("type", "status");

-- CreateIndex
CREATE INDEX "Asset3d_status_publishedAt_idx" ON "Asset3d"("status", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Asset3d_type_slug_version_key" ON "Asset3d"("type", "slug", "version");

