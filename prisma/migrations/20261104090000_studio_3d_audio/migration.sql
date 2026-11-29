-- CreateTable
CREATE TABLE "Studio3dAudio" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Studio3dAudio_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Studio3dAudio_projectId_createdAt_idx" ON "Studio3dAudio"("projectId", "createdAt");

-- AddForeignKey
ALTER TABLE "Studio3dAudio" ADD CONSTRAINT "Studio3dAudio_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Studio3dProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

