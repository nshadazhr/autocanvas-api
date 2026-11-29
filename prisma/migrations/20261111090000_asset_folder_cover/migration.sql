-- Optional cover picture for asset library folders.

-- AlterTable
ALTER TABLE "AssetFolder" ADD COLUMN     "coverContentType" TEXT,
ADD COLUMN     "coverLocation" TEXT,
ADD COLUMN     "coverUpdatedAt" TIMESTAMP(3);
