-- 2D Studio picture library (backgrounds and props uploaded by a Super Admin).

-- CreateEnum
CREATE TYPE "Asset2dType" AS ENUM ('BACKGROUND', 'PROP');

-- CreateEnum
CREATE TYPE "Asset2dStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateTable
CREATE TABLE "Asset2d" (
    "id" TEXT NOT NULL,
    "type" "Asset2dType" NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "tags" TEXT[],
    "status" "Asset2dStatus" NOT NULL DEFAULT 'DRAFT',
    "fileLocation" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "originalName" TEXT NOT NULL,
    "createdById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Asset2d_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Asset2d_type_status_idx" ON "Asset2d"("type", "status");

-- CreateIndex
CREATE INDEX "Asset2d_status_name_idx" ON "Asset2d"("status", "name");
