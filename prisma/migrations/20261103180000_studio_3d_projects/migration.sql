-- CreateTable
CREATE TABLE "Studio3dProject" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "aspectRatio" TEXT NOT NULL DEFAULT '16:9',
    "document" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Studio3dProject_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Studio3dProject_userId_updatedAt_idx" ON "Studio3dProject"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "Studio3dProject" ADD CONSTRAINT "Studio3dProject_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

