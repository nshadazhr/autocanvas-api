-- Moves 3D Studio audio from one project to the user's library, shared by all of their projects.
-- Existing files keep their id (timelines refer to it) and their storage location; nothing is moved or deleted.

-- CreateEnum
CREATE TYPE "UserAudioSource" AS ENUM ('UPLOAD', 'SCENE_AUDIO', 'STORY_AUDIO');

-- CreateTable
CREATE TABLE "UserAudio" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sourceType" "UserAudioSource" NOT NULL DEFAULT 'UPLOAD',
    "sourceId" INTEGER,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserAudio_pkey" PRIMARY KEY ("id")
);

-- Copy every project file into its owner's library as an upload.
INSERT INTO "UserAudio" ("id", "userId", "name", "location", "contentType", "size", "sourceType", "createdAt")
SELECT a."id", p."userId", a."name", a."location", a."contentType", a."size", 'UPLOAD', a."createdAt"
FROM "Studio3dAudio" a
JOIN "Studio3dProject" p ON p."id" = a."projectId";

-- DropForeignKey
ALTER TABLE "Studio3dAudio" DROP CONSTRAINT "Studio3dAudio_projectId_fkey";

-- DropTable
DROP TABLE "Studio3dAudio";

-- CreateIndex
CREATE INDEX "UserAudio_userId_deletedAt_createdAt_idx" ON "UserAudio"("userId", "deletedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UserAudio_userId_sourceType_sourceId_key" ON "UserAudio"("userId", "sourceType", "sourceId");

-- AddForeignKey
ALTER TABLE "UserAudio" ADD CONSTRAINT "UserAudio_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
